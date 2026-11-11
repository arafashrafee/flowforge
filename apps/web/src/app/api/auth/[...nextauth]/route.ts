import type { NextRequest } from "next/server";

import { handlers } from "@/auth";
import { getRequestClientIp } from "@/lib/server/client-ip.mjs";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/server/rate-limit";

async function credentialEmail(request: Request): Promise<unknown> {
  const contentType = request.headers.get("content-type") ?? "";
  // Match Auth.js: JSON takes precedence and duplicate form fields are last-wins.
  try {
    if (contentType.includes("application/json")) {
      const body: unknown = await request.json();
      if (body && typeof body === "object" && "email" in body) return body.email;
    } else if (contentType.includes("application/x-www-form-urlencoded")) {
      return new URLSearchParams(await request.text()).getAll("email").at(-1);
    }
  } catch {
    // Auth.js handles malformed credentials. The request has used its IP quota.
  }
}

/**
 * Auth.js catch-all route.
 *
 * GET passes straight through (CSRF/session reads are safe and frequent).
 * POST is the auth surface (credentials sign-in, sign-out), so it is
 * rate-limited per client IP; the per-email bucket is applied by the login
 * server action (and, for direct API attempts, by the callback parsing below
 * — both write the same `loginEmail` key, so the two paths never loosen the
 * other's budget).
 */
export const GET = handlers.GET;

export async function POST(request: NextRequest): Promise<Response> {
  const ipLimit = await consumeRateLimit("loginIp", getRequestClientIp());
  if (!ipLimit.allowed) {
    return rateLimitedResponse(ipLimit.retryAfterSeconds, ipLimit.unavailable);
  }

  const segments = request.nextUrl.pathname.split("/").filter(Boolean);
  if (segments.at(-2) === "callback" && segments.at(-1) === "credentials") {
    // The clone leaves the original request body for Auth.js.
    const email = await credentialEmail(request.clone());
    if (typeof email === "string" && email.trim()) {
      const emailLimit = await consumeRateLimit("loginEmail", email.trim().toLowerCase());
      if (!emailLimit.allowed) {
        return rateLimitedResponse(emailLimit.retryAfterSeconds, emailLimit.unavailable);
      }
    }
  }

  return handlers.POST(request);
}
