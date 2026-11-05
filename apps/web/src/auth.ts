import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";

import { loginSchema } from "@/lib/validation";

/**
 * Auth.js (next-auth@5 beta) configuration — JWT session strategy.
 *
 * Identity claims (id/role/organizationId) are stored directly on the JWT
 * payload: the stock `JWT` interface extends `Record<string, unknown>`, so no
 * module augmentation is required. The session callback re-exposes the user
 * id via a `typeof`-narrowed assignment; role/organization stay in the token
 * and are re-read from the database in the session DAL (`lib/server/session`).
 *
 * SECURITY / PRODUCTION TODO (documented in the Phase 1A report):
 *  - `trustHost: true` accepts any Host header. Acceptable for local dev and
 *    when AUTH_URL is set to the canonical origin (Auth.js validates against
 *    it); tighten to the exact host before public deployment.
 *  - Credentials auth cannot prove email ownership. Verified email lands in a
 *    later phase together with password reset.
 */
export const { handlers, auth, signIn, signOut } = NextAuth({
  session: { strategy: "jwt" },
  trustHost: true,
  pages: { signIn: "/login" },
  providers: [
    Credentials({
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(rawCredentials) {
        // Assertion-free parse: the same Zod contract used everywhere else.
        const parsed = loginSchema.safeParse({
          email: rawCredentials?.email ?? "",
          password: rawCredentials?.password ?? "",
        });
        if (!parsed.success) return null;

        // Lazy import keeps Prisma/argon2 out of the proxy's module graph.
        const { verifyCredentials } = await import("@/lib/server/auth-service");
        return verifyCredentials(parsed.data);
      },
    }),
  ],
  callbacks: {
    /**
     * Persist identity claims into the JWT right after a successful login.
     * `User | AdapterUser` does not declare our custom claims — `"role" in
     * user` / `"organizationId" in user` narrow them jointly (TS applies
     * unlisted-property narrowing), letting the assignment back through the
     * JWT's index signature without a single cast.
     */
    jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        if ("role" in user) token.role = user.role;
        if ("organizationId" in user) token.organizationId = user.organizationId;
      }
      return token;
    },
    /** Expose the verified user id from the JWT's claims on the session. */
    session({ session, token }) {
      if (session.user && typeof token.id === "string") {
        session.user.id = token.id;
      }
      return session;
    },
  },
});
