import { NextResponse, type NextRequest } from "next/server";
import { getToken, type JWT } from "next-auth/jwt";

import { isAllowedRequestHost } from "@/lib/server/app-origin";

/**
 * Auth gate (Next.js 16 `proxy.ts` — the renamed middleware).
 *
 * The session JWT is cryptographically verified here (Auth.js A256CBC-HS512
 * JWE, `next-auth/jwt`'s `getToken`) — no DB access, only local key material,
 * so rejection happens BEFORE any protected segment renders. This matters
 * under `cacheComponents`: per-segment prerendering ships a protected route's
 * static content in the flight payload even when the layout gate later
 * redirects, so a forged cookie must never reach the render at all. The
 * layout's `requireUser()` stays the authority for live state (deleted users
 * drop their session immediately, renamed orgs show up instantly).
 *
 *  - GET/HEAD /api/health and /api/ready        → pass through on any Host
 *    (container and load-balancer probes address the container directly)
 *  - Production Host other than AUTH_URL's       → 421, nothing else runs
 *  - Invalid/absent session + protected page → 302 to /login?from=<path>
 *  - Valid session + /login or /signup       → 302 to /
 *  - POST /api/hooks/workflows/:id           → pass through (token-authenticated)
 *  - Everything else (incl. all /api/*)      → pass through
 */

const SESSION_COOKIE_NAMES = [
  "authjs.session-token",
  "__Secure-authjs.session-token", // https deployments
] as const;

/** Signed-out only: a signed-in visitor is sent to the dashboard. */
const PUBLIC_PATHS = new Set(["/login", "/signup", "/forgot-password"]);
/** Reachable signed in or out: emailed links must work in any browser state. */
const OPEN_PATHS = new Set(["/reset-password", "/verify-email"]);
const AUTH_API_PREFIX = "/api/auth";
/** Unauthenticated probes. They return only up/down state, never data. */
const PROBE_PATHS = new Set(["/api/health", "/api/ready"]);

/** Finds a present session cookie (name + value) without validating it. */
function readSessionCookie(
  request: NextRequest,
): { name: string; value: string } | null {
  for (const name of SESSION_COOKIE_NAMES) {
    const value = request.cookies.get(name)?.value;
    if (typeof value === "string" && value.length > 0) return { name, value };
  }
  return null;
}

/**
 * `true` only when the cookie decrypts to a well-formed Auth.js JWT. A
 * missing AUTH_SECRET or any decode failure fails CLOSED (treated as
 * unauthenticated) — the proxy must never widen access.
 */
async function hasValidSessionJwt(request: NextRequest): Promise<boolean> {
  const cookie = readSessionCookie(request);
  if (!cookie) return false;

  const secret = process.env.AUTH_SECRET;
  if (typeof secret !== "string" || secret.length === 0) return false;

  try {
    const token: JWT | null = await getToken({
      // Cookie value only — never fall back to `Authorization` headers.
      req: request,
      secret,
      cookieName: cookie.name,
    });
    return token !== null;
  } catch {
    // Forged/expired/malformed tokens land here too — fail closed.
    return false;
  }
}

export async function proxy(request: NextRequest) {
  if (
    PROBE_PATHS.has(request.nextUrl.pathname) &&
    (request.method === "GET" || request.method === "HEAD")
  ) {
    return NextResponse.next();
  }

  // Host-header pinning: never render, redirect or build links for a host
  // other than the canonical one.
  if (!isAllowedRequestHost(request.headers.get("host"))) {
    return new NextResponse(null, { status: 421, headers: { "cache-control": "no-store" } });
  }

  const { pathname, search } = request.nextUrl;
  if (OPEN_PATHS.has(pathname)) return NextResponse.next();
  const authed = await hasValidSessionJwt(request);

  if (PUBLIC_PATHS.has(pathname)) {
    if (authed) {
      const url = request.nextUrl.clone();
      url.pathname = "/";
      url.search = "";
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  if (pathname.startsWith(AUTH_API_PREFIX)) return NextResponse.next();

  // Inbound webhooks authenticate with their own bearer token, never a session.
  if (request.method === "POST" && /^\/api\/hooks\/workflows\/[^/]+$/.test(pathname)) {
    return NextResponse.next();
  }

  // Admission owns its live authentication and JSON 401 response.
  if (request.method === "POST" && /^\/api\/workflows\/[^/]+\/executions$/.test(pathname)) {
    return NextResponse.next();
  }

  if (!authed) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    url.searchParams.set("from", `${pathname}${search}`);
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  // Skip next internals and static asset extensions; page + API routes only.
  matcher: [
    "/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|txt|xml|woff2?)$).*)",
  ],
};
