import { createHash, randomBytes } from "node:crypto";
import { db, Prisma, type AuthTokenPurpose } from "@flowforge/db";

/**
 * Single-use emailed tokens for email verification and password reset.
 *
 * The raw token exists only in the email and the user's browser. The database
 * holds its SHA-256 digest, the purpose, the address it was sent to and an
 * expiry. Consumption is one conditional UPDATE, so two concurrent clicks
 * cannot both succeed.
 */
export const AUTH_TOKEN_TTL_MS: Record<AuthTokenPurpose, number> = {
  EMAIL_VERIFICATION: 24 * 60 * 60 * 1000,
  PASSWORD_RESET: 30 * 60 * 1000,
};

const TOKEN_PREFIX: Record<AuthTokenPurpose, string> = {
  EMAIL_VERIFICATION: "ffev_",
  PASSWORD_RESET: "ffpr_",
};

const TOKEN_PATTERN = /^ff(?:ev|pr)_[A-Za-z0-9_-]{43}$/;

export function authTokenDigest(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

/** Shape check before any DB work; never throws. */
export function isWellFormedAuthToken(raw: unknown, purpose: AuthTokenPurpose): raw is string {
  return typeof raw === "string" && TOKEN_PATTERN.test(raw) && raw.startsWith(TOKEN_PREFIX[purpose]);
}

type Tx = Prisma.TransactionClient;

/**
 * Issue a fresh token and void every earlier unused token of the same
 * purpose for this user, so only the newest emailed link works.
 *
 * Every timestamp comes from the database clock (`now()`), so the table's
 * lifetime and used-after-created CHECKs never trip on app/DB clock skew.
 */
export async function issueAuthToken(input: { userId: string; email: string; purpose: AuthTokenPurpose },
  client: Tx | typeof db = db): Promise<{ token: string; expiresAt: Date }> {
  const token = `${TOKEN_PREFIX[input.purpose]}${randomBytes(32).toString("base64url")}`;
  const ttlSeconds = AUTH_TOKEN_TTL_MS[input.purpose] / 1000;
  const run = async (tx: Tx) => {
    await voidAuthTokens(tx, input.userId, input.purpose);
    const rows = await tx.$queryRaw<{ expiresAt: Date }[]>`
      INSERT INTO "AuthToken" ("id", "userId", "purpose", "tokenHash", "email", "expiresAt", "createdAt")
      VALUES (gen_random_uuid(), ${input.userId}, ${input.purpose}::"AuthTokenPurpose",
        ${authTokenDigest(token)}, ${input.email}, now() + make_interval(secs => ${ttlSeconds}), now())
      RETURNING "expiresAt"`;
    return rows[0]!.expiresAt;
  };
  const expiresAt = "$transaction" in client ? await client.$transaction(run) : await run(client);
  return { token, expiresAt };
}

/**
 * Mark every unused token of one purpose used (database clock). `now()` is the
 * transaction's start time, so a token committed by another transaction after
 * this one began has a later createdAt; GREATEST keeps usedAt >= createdAt.
 */
export async function voidAuthTokens(tx: Tx, userId: string, purpose: AuthTokenPurpose): Promise<void> {
  await tx.$executeRaw`UPDATE "AuthToken" SET "usedAt" = GREATEST(now(), "createdAt")
    WHERE "userId" = ${userId} AND "purpose" = ${purpose}::"AuthTokenPurpose" AND "usedAt" IS NULL`;
}

export type ConsumedAuthToken = { userId: string; email: string };

/**
 * Atomically mark a valid token used and return its owner. Fails (null) for
 * unknown, expired, already used, wrong-purpose tokens, and for tokens issued
 * to an address the account no longer has.
 */
export async function consumeAuthToken(tx: Tx, raw: unknown, purpose: AuthTokenPurpose): Promise<ConsumedAuthToken | null> {
  if (!isWellFormedAuthToken(raw, purpose)) return null;
  const rows = await tx.$queryRaw<{ userId: string; email: string }[]>`
    UPDATE "AuthToken" t SET "usedAt" = GREATEST(now(), t."createdAt")
    FROM "User" u
    WHERE t."tokenHash" = ${authTokenDigest(raw)}
      AND t."purpose" = ${purpose}::"AuthTokenPurpose"
      AND t."usedAt" IS NULL
      AND t."expiresAt" > now()
      AND u."id" = t."userId"
      AND u."email" = t."email"
    RETURNING t."userId", t."email"`;
  return rows[0] ?? null;
}
