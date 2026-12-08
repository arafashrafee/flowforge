-- Phase 6B credentials vault. Only authenticated envelope ciphertext is stored;
-- the master key (CREDENTIAL_ENCRYPTION_KEY) never reaches the database.
BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE TYPE "CredentialType" AS ENUM ('BEARER_TOKEN', 'API_KEY_HEADER');

CREATE TABLE "Credential" (
    "id" UUID NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "CredentialType" NOT NULL,
    "headerName" TEXT,
    "keyVersion" INTEGER NOT NULL,
    "wrappedKey" BYTEA NOT NULL,
    "ciphertext" BYTEA NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "rotatedAt" TIMESTAMP(3),
    CONSTRAINT "Credential_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Credential_name_check" CHECK (char_length("name") BETWEEN 1 AND 80),
    CONSTRAINT "Credential_key_version_check" CHECK ("keyVersion" BETWEEN 1 AND 65535),
    -- 12-byte IV + 16-byte GCM tag + 32-byte data key.
    CONSTRAINT "Credential_wrapped_key_check" CHECK (octet_length("wrappedKey") = 60),
    -- 12-byte IV + 16-byte GCM tag + 1..4096 secret bytes.
    CONSTRAINT "Credential_ciphertext_check" CHECK (octet_length("ciphertext") BETWEEN 29 AND 4124),
    CONSTRAINT "Credential_header_name_check" CHECK (
        ("type" = 'BEARER_TOKEN' AND "headerName" IS NULL) OR
        ("type" = 'API_KEY_HEADER' AND "headerName" ~ '^[A-Za-z0-9!#$%&''*+.^_`|~-]{1,64}$')
    )
);

CREATE INDEX "Credential_keyVersion_idx" ON "Credential"("keyVersion");
CREATE INDEX "Credential_createdById_idx" ON "Credential"("createdById");
CREATE UNIQUE INDEX "Credential_organizationId_name_key" ON "Credential"("organizationId", "name");

ALTER TABLE "Credential" ADD CONSTRAINT "Credential_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Credential" ADD CONSTRAINT "Credential_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
COMMIT;
