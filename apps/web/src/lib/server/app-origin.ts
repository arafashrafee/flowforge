/**
 * The one canonical origin for links FlowForge emails or returns
 * (verification, password reset, invitations).
 *
 * It never comes from the request's Host or Origin headers: those are client
 * controlled, so building links from them lets an attacker mail a victim a
 * genuine reset or invitation link that points at the attacker's host.
 *
 * Production requires AUTH_URL as an https origin (http only for loopback
 * rehearsals). Development falls back to http://localhost:3000.
 */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export class AppOriginError extends Error {
  constructor() {
    super("AUTH_URL must be set to the app's canonical https origin in production.");
    this.name = "AppOriginError";
  }
}

export function getAppOrigin(env: Record<string, string | undefined> = process.env): string {
  const raw = env.AUTH_URL;
  if (!raw) {
    if (env.NODE_ENV === "production") throw new AppOriginError();
    return "http://localhost:3000";
  }
  let url: URL;
  try { url = new URL(raw); } catch { throw new AppOriginError(); }
  const secure = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  if (!secure || url.username || url.password) throw new AppOriginError();
  return url.origin;
}

/** Absolute link under the canonical origin, with query parameters encoded. */
export function appUrl(path: string, params: Record<string, string> = {},
  env: Record<string, string | undefined> = process.env): string {
  const url = new URL(path, getAppOrigin(env));
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/**
 * Host header check for the proxy. In production with AUTH_URL set, only the
 * canonical host is served; anything else is refused before Auth.js or any
 * page sees it. Development and test are not restricted.
 */
export function isAllowedRequestHost(host: string | null,
  env: Record<string, string | undefined> = process.env): boolean {
  if (env.NODE_ENV !== "production" || !env.AUTH_URL) return true;
  if (!host) return false;
  try { return new URL(env.AUTH_URL).host.toLowerCase() === host.toLowerCase(); }
  catch { return false; }
}
