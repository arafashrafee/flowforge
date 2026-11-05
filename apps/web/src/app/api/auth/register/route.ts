import { NextResponse } from "next/server";

import { registerUser } from "@/lib/server/auth-service";
import {
  clientIpFromHeader,
  consumeRateLimit,
  rateLimitedResponse,
} from "@/lib/server/rate-limit";
import { registerSchema, zodFieldErrors } from "@/lib/validation";

/**
 * Public JSON registration endpoint.
 *
 * Requires `content-type: application/json` — soft CSRF hardening: the
 * cross-site `<form>` attacks that JSON endpoints shrug off. The browser UI
 * registers through the `signUpAction` server action (CSRF-protected by
 * Next), so this route serves API clients and the test suite.
 *
 * Responses:
 *  - 201 — account + personal workspace created (narrow user DTO, no hash)
 *  - 400 — validation failures (field-level messages) or wrong content type
 *  - 409 — email already registered (unique-user enforcement)
 *  - 429 — registration rate limit (5 per 10 minutes per IP), Retry-After
 *  - 500 — unexpected failure
 */
export async function POST(request: Request): Promise<Response> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    return NextResponse.json(
      { error: "Content-Type must be application/json." },
      { status: 400 },
    );
  }

  const ip = clientIpFromHeader(
    request.headers.get("x-forwarded-for"),
    request.headers.get("x-real-ip"),
  );
  const { allowed, retryAfterSeconds } = await consumeRateLimit("register", ip);
  if (!allowed) return rateLimitedResponse(retryAfterSeconds);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Request body must be valid JSON." },
      { status: 400 },
    );
  }

  const parsed = registerSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed.", fieldErrors: zodFieldErrors(parsed.error) },
      { status: 400 },
    );
  }

  const result = await registerUser(parsed.data);
  if (!result.ok) {
    return NextResponse.json(
      { error: "An account with this email already exists." },
      { status: 409 },
    );
  }

  return NextResponse.json({ user: result.user }, { status: 201 });
}
