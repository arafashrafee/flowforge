import type { NextRequest } from "next/server";

import { handlers } from "@/auth";
import {
  clientIpFromHeader,
  consumeRateLimit,
  rateLimitedResponse,
} from "@/lib/server/rate-limit";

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
  const ip = clientIpFromHeader(
    request.headers.get("x-forwarded-for"),
    request.headers.get("x-real-ip"),
  );
  const ipLimit = await consumeRateLimit("loginIp", ip);
  if (!ipLimit.allowed) return rateLimitedResponse(ipLimit.retryAfterSeconds);

  if (new URL(request.url).pathname.endsWith("/callback/credentials")) {
    const contentType = request.headers.get("content-type") ?? "";
    const isForm =
      contentType.includes("application/x-www-form-urlencoded") ||
      contentType.includes("multipart/form-data");
    if (isForm) {
      try {
        // Clone keeps the original stream intact for Auth.js' handler.
        const form = await request.clone().formData();
        const email = form.get("email");
        if (typeof email === "string" && email.length > 0) {
          const emailLimit = await consumeRateLimit(
            "loginEmail",
            email.trim().toLowerCase(),
          );
          if (!emailLimit.allowed) {
            return rateLimitedResponse(emailLimit.retryAfterSeconds);
          }
        }
      } catch {
        // Malformed body — let Auth.js answer with its own error.
      }
    }
  }

  return handlers.POST(request);
}
