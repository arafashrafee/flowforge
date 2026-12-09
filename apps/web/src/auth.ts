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
 * Host handling (Phase 6D): the Host header is trusted only outside
 * production. In production Auth.js trusts the host only when AUTH_URL names
 * the canonical origin, which next-auth then uses instead of the request's
 * Host; the proxy also refuses any other Host (`isAllowedRequestHost`).
 * Without AUTH_URL production auth fails closed (UntrustedHost).
 *
 * Revocation: the JWT carries `sv` (User.sessionVersion at login). Every
 * session read re-checks it, so a password reset signs out every device.
 */
export const { handlers, auth, signIn, signOut } = NextAuth({
  session: { strategy: "jwt" },
  trustHost: process.env.NODE_ENV !== "production" || Boolean(process.env.AUTH_URL),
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
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        if ("role" in user) token.role = user.role;
        if ("organizationId" in user) token.organizationId = user.organizationId;
        token.sv = "sessionVersion" in user && typeof user.sessionVersion === "number" ? user.sessionVersion : 0;
        return token;
      }
      if (typeof token.id !== "string") return null;
      // Tokens minted before Phase 6D carry no `sv`; they match version 0.
      const issued = typeof token.sv === "number" ? token.sv : 0;
      const { readSessionVersion } = await import("@/lib/server/auth-service");
      const current = await readSessionVersion(token.id);
      // A deleted user (null) keeps the token: downstream lookups already
      // treat it as signed out and show the generic recovery page.
      return current === null || current === issued ? token : null;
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
