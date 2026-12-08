/**
 * Operator command for master-key rotation (see docs/phase-6b-credentials-vault.md).
 * Run with the NEW key as CREDENTIAL_ENCRYPTION_KEY/_VERSION and the old one in
 * CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS. Prints counts and ids only.
 */
import { db } from "@flowforge/db";
import { parseCredentialKeyring } from "@flowforge/db/credential-envelope";
import { rewrapCredentialsToCurrentKey } from "../src/credentials/rewrap.js";

try {
  const result = await rewrapCredentialsToCurrentKey(parseCredentialKeyring(process.env));
  console.log(JSON.stringify({ rewrapped: result.rewrapped, failed: result.failedIds.length, failedIds: result.failedIds }));
  process.exitCode = result.failedIds.length === 0 ? 0 : 1;
} catch (error) {
  console.error("credential rewrap failed:", error instanceof Error ? error.name : "UnknownError");
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
