import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic auth gate (Next.js 16 `proxy.ts` — the renamed middleware).
 *
 * This is a fast path over cookie presence only: no crypto, no DB. A valid
 * signed session cookie is the one signal we can trust exists; the
 * authoritative session check happens in the dashboard layout render
 * (`requireUser`), so a stale/forged cookie still cannot reach protected UI.
 *
 *  - Unauthenticated + protected page  → 302 to /login?from=<path>
 *  - Authenticated + /login or /signup → 302 to /
 *  - Everything else                   → pass through
 */

const SESSION_COOKIE_NAMES = [
  "authjs.session-token",
  "__Secure-authjs.session-token", // https deployments
] as const;

const PUBLIC_PATHS = new Set(["/login", "/signup"]);
const AUTH_API_PREFIX = "/api/auth";

function hasSessionCookie(request: NextRequest): boolean {
  return SESSION_COOKIE_NAMES.some((name) => {
    const value = request.cookies.get(name)?.value;
    return typeof value === "string" && value.length > 0;
  });
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const authed = hasSessionCookie(request);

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
