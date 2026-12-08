import { db } from "@flowforge/db";
import { rewrapCredentialDataKey, type CredentialKeyring } from "@flowforge/db/credential-envelope";

type Client = Pick<typeof db, "credential">;

/**
 * Master-key rotation (Phase 6B). Re-seals each data key still under an older
 * key version with the current master key. Secret ciphertext is never
 * decrypted or changed. Each row update is fenced on its old version and
 * wrapped key, so a concurrent secret rotation simply wins. Returns counts
 * only; failures are reported by id, never by content.
 */
export async function rewrapCredentialsToCurrentKey(keyring: CredentialKeyring, client: Client = db,
  batchSize = 100): Promise<{ rewrapped: number; failedIds: string[] }> {
  let rewrapped = 0;
  const failedIds: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const rows = await client.credential.findMany({
      where: { keyVersion: { not: keyring.currentVersion }, ...(cursor ? { id: { gt: cursor } } : {}) },
      select: { id: true, organizationId: true, type: true, headerName: true, keyVersion: true, wrappedKey: true },
      orderBy: { id: "asc" },
      take: batchSize,
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      try {
        const next = rewrapCredentialDataKey(keyring, {
          organizationId: row.organizationId, credentialId: row.id, type: row.type, headerName: row.headerName,
        }, row);
        const updated = await client.credential.updateMany({
          where: { id: row.id, organizationId: row.organizationId, keyVersion: row.keyVersion, wrappedKey: row.wrappedKey },
          data: { keyVersion: next.keyVersion, wrappedKey: next.wrappedKey, updatedAt: new Date() },
        });
        if (updated.count === 1) rewrapped += 1;
      } catch {
        failedIds.push(row.id);
      }
    }
    cursor = rows.at(-1)!.id;
  }
  return { rewrapped, failedIds };
}
