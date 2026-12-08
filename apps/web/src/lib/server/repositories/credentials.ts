import { db, Prisma } from "@flowforge/db"
import type { CreateCredentialInput, CredentialMetadata } from "@flowforge/validation"

import { sealSecret } from "@/lib/server/credential-vault"

/**
 * Tenant-scoped credential persistence (Phase 6B). Every query filters by the
 * caller's organizationId. `wrappedKey` and `ciphertext` are never selected
 * here: the web app writes secrets but never reads them back.
 */
const metadataSelect = {
  id: true,
  name: true,
  type: true,
  headerName: true,
  createdAt: true,
  updatedAt: true,
  rotatedAt: true
} as const satisfies Prisma.CredentialSelect

type MetadataRow = Prisma.CredentialGetPayload<{ select: typeof metadataSelect }>

function toMetadata(row: MetadataRow): CredentialMetadata {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    headerName: row.headerName,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    rotatedAt: row.rotatedAt?.toISOString() ?? null
  }
}

export async function listCredentials(organizationId: string): Promise<CredentialMetadata[]> {
  const rows = await db.credential.findMany({
    where: { organizationId },
    select: metadataSelect,
    orderBy: [{ name: "asc" }, { id: "asc" }]
  })
  return rows.map(toMetadata)
}

/** Id + name pairs for the workflow editor's credential picker. */
export async function listCredentialOptions(
  organizationId: string
): Promise<{ id: string; name: string }[]> {
  return db.credential.findMany({
    where: { organizationId },
    select: { id: true, name: true },
    orderBy: [{ name: "asc" }, { id: "asc" }]
  })
}

export type CreateCredentialResult =
  { ok: true; credential: CredentialMetadata } | { ok: false; reason: "duplicate_name" }

export async function createCredential(
  organizationId: string,
  createdById: string,
  input: CreateCredentialInput
): Promise<CreateCredentialResult> {
  // The id is generated before encryption because both seals bind it as AAD.
  const id = crypto.randomUUID()
  const headerName = input.type === "API_KEY_HEADER" ? input.headerName : null
  const sealed = sealSecret(
    { organizationId, credentialId: id, type: input.type, headerName },
    input.secret
  )
  try {
    const row = await db.credential.create({
      data: {
        id,
        organizationId,
        createdById,
        name: input.name,
        type: input.type,
        headerName,
        keyVersion: sealed.keyVersion,
        wrappedKey: sealed.wrappedKey,
        ciphertext: sealed.ciphertext
      },
      select: metadataSelect
    })
    return { ok: true, credential: toMetadata(row) }
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { ok: false, reason: "duplicate_name" }
    }
    throw error
  }
}

export type RotateCredentialResult =
  { ok: true; credential: CredentialMetadata } | { ok: false; reason: "not_found" }

/** Replaces the secret with a fresh data key under the current master key. */
export async function rotateCredentialSecret(
  organizationId: string,
  credentialId: string,
  secret: string
): Promise<RotateCredentialResult> {
  const existing = await db.credential.findFirst({
    where: { id: credentialId, organizationId },
    select: { id: true, type: true, headerName: true }
  })
  if (!existing) return { ok: false, reason: "not_found" }
  const sealed = sealSecret(
    {
      organizationId,
      credentialId: existing.id,
      type: existing.type,
      headerName: existing.headerName
    },
    secret
  )
  const now = new Date()
  // Tenant, type and header are re-checked in the WHERE so a concurrent change
  // can never pair this ciphertext with different bound metadata.
  const updated = await db.credential.updateMany({
    where: {
      id: existing.id,
      organizationId,
      type: existing.type,
      headerName: existing.headerName
    },
    data: {
      keyVersion: sealed.keyVersion,
      wrappedKey: sealed.wrappedKey,
      ciphertext: sealed.ciphertext,
      rotatedAt: now,
      updatedAt: now
    }
  })
  if (updated.count !== 1) return { ok: false, reason: "not_found" }
  const row = await db.credential.findFirst({
    where: { id: existing.id, organizationId },
    select: metadataSelect
  })
  return row ? { ok: true, credential: toMetadata(row) } : { ok: false, reason: "not_found" }
}

export async function deleteCredential(
  organizationId: string,
  credentialId: string
): Promise<boolean> {
  const deleted = await db.credential.deleteMany({ where: { id: credentialId, organizationId } })
  return deleted.count === 1
}

/** Credential ids referenced by a workflow graph that do not belong to the tenant. */
export async function findForeignCredentialIds(
  organizationId: string,
  ids: readonly string[],
  client: Pick<typeof db, "credential"> = db
): Promise<string[]> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return []
  const owned = await client.credential.findMany({
    where: { organizationId, id: { in: unique } },
    select: { id: true }
  })
  const ownedIds = new Set(owned.map((row) => row.id))
  return unique.filter((id) => !ownedIds.has(id))
}
