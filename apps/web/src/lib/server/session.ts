import { cache } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { auth } from "@/auth";
import { findUserById, type SessionUser } from "@/lib/server/auth-service";

/**
 * Request-time session DAL.
 *
 * `cache()` dedupes within a single render pass; there is NO `use cache`
 * directive here on purpose — session reads are private (cookie-derived) and
 * per-request caching is exactly what we want. Under `cacheComponents` these
 * calls must run inside a `<Suspense>` boundary, which the dashboard layout
 * provides via its `AuthorizedShell` child.
 *
 * The JWT only guarantees identity claims (id), so we re-read the live user
 * row: renamed orgs show up instantly and deleted users drop their session
 * before the token would expire.
 */

async function readSessionUser(): Promise<SessionUser | null> {
  // Keep Auth.js CSRF randomness out of Next runtime prerender/prefetch.
  await connection();
  const session = await auth();
  const id = session?.user?.id;
  if (!id) return null;
  return findUserById(id);
}

/** Deduped per request — safe to call from any server component. */
export const getCurrentUser = cache(readSessionUser);

/**
 * Gate for authenticated surfaces: redirects to workspace recovery when there is
 * no live session. `redirect()` returns `never`, so after this call TS knows
 * `user` is non-null.
 */
export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/workspace-unavailable");
  return user;
}

/**
 * Avatar initials from name or email: first letters of the first and last
 * token, or the first two characters for a single token. Deterministic and
 * injective enough for a decorative fallback.
 */
export function initialsFor(user: { name: string | null; email: string }): string {
  const source = (user.name ?? user.email).trim();
  const tokens = source.split(/[\s._@-]+/).filter((token) => token.length > 0);
  if (tokens.length === 0) return "?";

  const [first, ...rest] = tokens;
  if (rest.length === 0) {
    return first!.slice(0, 2).toUpperCase();
  }
  const last = rest[rest.length - 1]!;
  return `${first![0] ?? ""}${last[0] ?? ""}`.toUpperCase() || "?";
}
