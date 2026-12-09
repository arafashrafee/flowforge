-- Phase 6D auth hardening: email verification, password reset and session
-- revocation. Existing accounts are treated as verified so nobody is locked out;
-- new signups start unverified.
BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "User" ADD COLUMN "emailVerifiedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD CONSTRAINT "User_session_version_check" CHECK ("sessionVersion" >= 0);
UPDATE "User" SET "emailVerifiedAt" = "createdAt" WHERE "emailVerifiedAt" IS NULL;

CREATE TYPE "AuthTokenPurpose" AS ENUM ('EMAIL_VERIFICATION', 'PASSWORD_RESET');

CREATE TABLE "AuthToken" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "purpose" "AuthTokenPurpose" NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "email" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuthToken_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AuthToken_token_hash_check" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
    -- Reset links live 30 minutes, verification links 24 hours.
    CONSTRAINT "AuthToken_lifetime_check" CHECK (
        "expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + INTERVAL '24 hours'
    ),
    CONSTRAINT "AuthToken_used_check" CHECK ("usedAt" IS NULL OR "usedAt" >= "createdAt")
);

CREATE UNIQUE INDEX "AuthToken_tokenHash_key" ON "AuthToken"("tokenHash");
CREATE INDEX "AuthToken_userId_purpose_idx" ON "AuthToken"("userId", "purpose");
CREATE INDEX "AuthToken_expiresAt_idx" ON "AuthToken"("expiresAt");

ALTER TABLE "AuthToken" ADD CONSTRAINT "AuthToken_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
COMMIT;
