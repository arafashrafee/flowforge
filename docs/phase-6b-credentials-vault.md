# Phase 6B — credentials vault

Status: implemented on `feat/phase-6b-credentials-vault` (not yet released). Implements the deferred credential paragraph of `phase-3b3a-secure-http-execution.md`. HTTP execution itself stays out of production admission: `isEligibleManualExecutionGraph` is unchanged, the production processor still binds no transport, and the vault only becomes reachable through the guarded HTTP path.

## What exists
- `Credential` table (`20261208090000_credentials_vault`): tenant-owned rows with `name`, `type` (`BEARER_TOKEN` | `API_KEY_HEADER`), non-secret `headerName`, `keyVersion`, `wrappedKey`, `ciphertext` and timestamps. No plaintext column exists. CHECKs bound name length, key version, the 60-byte wrapped key, ciphertext length (1–4096 secret bytes) and type/header consistency. Unique `(organizationId, name)`. Deleting an organization cascades; deleting a user nulls `createdById`.
- `packages/db/credential-envelope.ts` (`@flowforge/db/credential-envelope`): the only crypto code, shared by web and worker. Server-only (`node:crypto`).
- `apps/web/src/lib/server/credential-vault.ts` + `repositories/credentials.ts`: keyring loading, seal on create/rotate, metadata-only reads.
- `/api/organization/credentials` (GET list, POST create), `/[id]/rotate` (POST), `/[id]` (DELETE). Every handler uses `requireApiOrganizationContext` + `requireApiPermission(context, "credential:manage")`, an ADMIN-only permission.
- Integrations page: ADMIN credential management (create, rotate, delete); MEMBERs see a notice only. The demo integration fixtures are gone.
- Workflow editor: HTTP Request nodes get an optional `credentialId` picker fed by id/name pairs only.
- Worker: `apps/worker/src/credentials/http-credential.ts` (tenant-bound lookup + decrypt), injection in `durable-attempt.ts` → `secure-request.ts`, and `credentials/rewrap.ts` + `pnpm --filter @flowforge/worker credentials:rewrap` for master-key rotation.

## Envelope format
All seals are AES-256-GCM with a random 12-byte IV and 16-byte tag, stored as `iv | tag | ciphertext`.

1. Create/rotate draws a fresh random 32-byte data key (DEK) and seals the secret with it. AAD = JSON of `["flowforge:credential-secret:v1", organizationId, credentialId, type, headerName, null]`.
2. The DEK is sealed by the master key of the current `keyVersion`. AAD = the same tuple with purpose `credential-dek` and the key version.
3. The credential UUID is generated in the app before sealing, so both seals bind it.

Consequences: copying a row to another tenant or id, editing `type`/`headerName`, swapping `keyVersion`, or flipping any byte fails authentication with the static `CREDENTIAL_DECRYPT_FAILED`. DEK and plaintext buffers are zeroed after use (best effort; JS strings cannot be wiped).

## Master key and rotation
- `CREDENTIAL_ENCRYPTION_KEY`: 64 hex chars (32 bytes). Required for any vault operation; absent means "unconfigured" and the API returns a static 503 / the worker fails `CREDENTIAL_UNAVAILABLE`. Malformed values never fall back. The all-zero key (CI fixture) is refused when `NODE_ENV=production`.
- `CREDENTIAL_ENCRYPTION_KEY_VERSION`: integer 1–65535, default 1.
- `CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS`: optional `version:hex,version:hex`, decrypt/rewrap only.

The key lives only in the deployment environment of web and worker, never in the database, workflow JSON or queue data. Rotation runbook:
1. Generate a new key (`openssl rand -hex 32`). Deploy web and worker with the new key as current (`_VERSION` incremented) and the old one in `_PREVIOUS_KEYS`. New writes use the new version; old rows still decrypt.
2. Run `pnpm --filter @flowforge/worker credentials:rewrap`. It re-seals only DEKs still under an older version (secrets are never decrypted), fences each update on the old version and wrapped key, and prints counts and failed ids only. Exit code 1 if any row failed.
3. Confirm `SELECT "keyVersion", count(*) FROM "Credential" GROUP BY 1` shows only the new version, then remove the old key from `_PREVIOUS_KEYS` and redeploy.

A suspected master-key compromise also requires rotating the tenant secrets themselves (the upstream API keys), because ciphertext already copied out of the database stays decryptable with the old key.

## Plaintext boundary
- The API accepts plaintext once (create/rotate), validates it (1–4096 printable ASCII, no CR/LF, no edge spaces), seals it, and returns metadata only with `Cache-Control: no-store`. Validation errors return issue paths and static messages, never the received value. JSON content type is required (forces a CORS preflight cross-site). Writes are rate limited per organization (`credentialWrite`, 60/hour).
- Web code never selects `wrappedKey`/`ciphertext`; it cannot read a secret back.
- Workflow JSON stores only `credentialId` (UUID). Publish rejects a draft that references an id outside the tenant.
- The worker resolves the credential with `WHERE id = $credentialId AND organizationId = $execution.organizationId`, where the organization comes from the fenced execution row, never from workflow JSON or queue data. Missing, foreign, tampered, metadata-mismatched or header-unsafe credentials fail with one static code, `CREDENTIAL_UNAVAILABLE`, before HTTP admission, so no network attempt or admission charge happens and tenants cannot probe other tenants' ids.
- The decrypted value lives in `HttpCredentialHeader`, which keeps it in a private field and redacts `toJSON`, `toString` and `util.inspect` (so pino, job results and errors print `[REDACTED]`). The transport reads it only when writing headers on the peer-verified socket; it cannot override fixed headers (`Host`, `Accept`, `Accept-Encoding`, `User-Agent`, `Connection`) and rejects unsafe names/values with `HTTP_REQUEST_UNSUPPORTED`. Checkpoints, queue payloads, results and errors carry no credential material; transport errors remain static codes.
- `BEARER_TOKEN` sends `Authorization: Bearer <secret>`; `API_KEY_HEADER` sends `<headerName>: <secret>`. Reserved, hop-by-hop, `proxy-*` and `sec-*` header names are refused at input and re-checked after decryption.

## Database grants
The runtime role gets `SELECT, INSERT, DELETE` and column-level `UPDATE ("keyVersion", "wrappedKey", "ciphertext", "updatedAt", "rotatedAt")` on `Credential`. Tenant, id, type, header name and name are immutable for the runtime role. Applied in `ops/rehearsal/grants.sql`, asserted by `ops/rehearsal/smoke.mjs`, and mirrored for CI in `apps/web/test/integration/runtime-role.ts`.

## Deletion semantics
Delete is immediate and hard. Published versions that still reference the id fail closed with `CREDENTIAL_UNAVAILABLE` at run time; editors show "Unavailable credential" for such nodes. There is no soft delete or reference check yet.

## Tests
- `apps/worker/test/credential-vault.test.ts`: round trip, fresh IV/DEK per seal, tamper detection (body, tag, IV, wrapped key, truncation), metadata/tenant/id/version binding, keyring parsing (fail closed, production zero-key refusal), rewrap, redaction in JSON/inspect/pino, tenant-bound resolver failures.
- `apps/worker/test/secure-request.test.ts` (Phase 6B block): header reaches the wire only on the verified socket; fixed-header overrides and injection rejected before any request bytes; errors carry no secret.
- `apps/web/test/credentials-route.test.ts`: 401/403 (MEMBER never reaches the repository), metadata-only and `no-store` responses, no plaintext in console output, validation without echo, 415/404/409/429/503 mapping.
- `apps/web/test/credentials-vault.integration.test.ts` (real DB + dev server): ADMIN CRUD over HTTP with no plaintext in responses, rendered page or stored bytes; MEMBER denied; cross-tenant list/rotate/delete denied; worker passes the header to the transport only and never into execution state; tampered and foreign credentials fail before admission; publish rejects foreign ids.

## Rollout
1. Set `CREDENTIAL_ENCRYPTION_KEY` (and `_VERSION=1`) for web and worker in every environment before deploying; keep it in the secret manager, not in `.env` files committed anywhere.
2. Apply the migration with the owner role, then apply the runtime grants (`ops/rehearsal/grants.sql` for the rehearsal stack).
3. Deploy web, then worker. Without the key, credential pages return 503 and nothing else changes.
4. HTTP execution remains disabled for production admission; enabling it is a separate reviewed change.

## Follow-ups (not in this phase)
- Reference-aware delete (block or warn when an active version uses the credential).
- Audit log of credential create/rotate/delete actors.
- KMS-backed master key instead of an environment variable.
