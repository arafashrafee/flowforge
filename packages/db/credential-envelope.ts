/**
 * Phase 6B credential envelope encryption. Server-only (node:crypto); never
 * import from client components. Shared by the web API (seal/rotate) and the
 * worker (open), so both sides use one audited format.
 *
 * Format (all AES-256-GCM, 12-byte random IV, 16-byte tag, layout iv|tag|ct):
 * - `ciphertext` = secret sealed by a random per-record 32-byte data key (DEK).
 *   AAD binds organizationId, credential id, type and header name, so moving
 *   the row to another tenant/id or editing its metadata fails authentication.
 * - `wrappedKey` = DEK sealed by the master key for `keyVersion`. AAD binds the
 *   same tenant/id plus keyVersion, so a version swap also fails.
 *
 * Errors are static codes only. Never attach plaintext, keys, ids or causes.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"

export const CREDENTIAL_ENVELOPE_IV_BYTES = 12
export const CREDENTIAL_ENVELOPE_TAG_BYTES = 16
export const CREDENTIAL_DATA_KEY_BYTES = 32
export const CREDENTIAL_SECRET_MAX_BYTES = 4096
export const CREDENTIAL_WRAPPED_KEY_BYTES =
  CREDENTIAL_ENVELOPE_IV_BYTES + CREDENTIAL_ENVELOPE_TAG_BYTES + CREDENTIAL_DATA_KEY_BYTES
const MAX_KEY_VERSION = 65535

export type CredentialVaultErrorCode =
  | "CREDENTIAL_VAULT_UNCONFIGURED"
  | "CREDENTIAL_VAULT_MISCONFIGURED"
  | "CREDENTIAL_KEY_UNAVAILABLE"
  | "CREDENTIAL_DECRYPT_FAILED"
  | "CREDENTIAL_SECRET_INVALID"

export class CredentialVaultError extends Error {
  constructor(readonly code: CredentialVaultErrorCode) {
    super(code)
    this.name = "CredentialVaultError"
  }
}

export type CredentialEnvelopeType = "BEARER_TOKEN" | "API_KEY_HEADER"

export interface CredentialKeyring {
  readonly currentVersion: number
  /** Version -> 32-byte master key. Retired versions decrypt/rewrap only. */
  readonly keys: ReadonlyMap<number, Buffer>
}

export interface CredentialBinding {
  readonly organizationId: string
  readonly credentialId: string
  readonly type: CredentialEnvelopeType
  readonly headerName: string | null
}

export interface SealedCredential {
  readonly keyVersion: number
  readonly wrappedKey: Buffer
  readonly ciphertext: Buffer
}

const HEX_KEY = /^[0-9a-fA-F]{64}$/

function parseVersion(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 1
  if (!/^\d{1,5}$/.test(raw.trim()))
    throw new CredentialVaultError("CREDENTIAL_VAULT_MISCONFIGURED")
  const version = Number(raw.trim())
  if (version < 1 || version > MAX_KEY_VERSION)
    throw new CredentialVaultError("CREDENTIAL_VAULT_MISCONFIGURED")
  return version
}

function parseKey(raw: string, production: boolean): Buffer {
  if (!HEX_KEY.test(raw)) throw new CredentialVaultError("CREDENTIAL_VAULT_MISCONFIGURED")
  const key = Buffer.from(raw, "hex")
  // The all-zero CI fixture key must never protect production data.
  if (production && key.every((byte) => byte === 0))
    throw new CredentialVaultError("CREDENTIAL_VAULT_MISCONFIGURED")
  return key
}

/**
 * Reads the operator keyring from the environment:
 * - CREDENTIAL_ENCRYPTION_KEY: current master key, 64 hex chars (required).
 * - CREDENTIAL_ENCRYPTION_KEY_VERSION: current version, 1..65535 (default 1).
 * - CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS: optional "version:hex,version:hex"
 *   list kept only until every row is rewrapped to the current version.
 * Missing key means unconfigured; malformed input never falls back to a default.
 */
export function parseCredentialKeyring(env: Record<string, string | undefined>): CredentialKeyring {
  const current = env.CREDENTIAL_ENCRYPTION_KEY?.trim()
  if (!current) throw new CredentialVaultError("CREDENTIAL_VAULT_UNCONFIGURED")
  const production = env.NODE_ENV === "production"
  const currentVersion = parseVersion(env.CREDENTIAL_ENCRYPTION_KEY_VERSION)
  const keys = new Map<number, Buffer>([[currentVersion, parseKey(current, production)]])
  const previous = env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS?.trim()
  if (previous) {
    for (const entry of previous.split(",")) {
      const separator = entry.indexOf(":")
      if (separator <= 0) throw new CredentialVaultError("CREDENTIAL_VAULT_MISCONFIGURED")
      const version = parseVersion(entry.slice(0, separator))
      if (keys.has(version)) throw new CredentialVaultError("CREDENTIAL_VAULT_MISCONFIGURED")
      keys.set(version, parseKey(entry.slice(separator + 1).trim(), production))
    }
  }
  return Object.freeze({ currentVersion, keys })
}

function aad(purpose: "secret" | "dek", binding: CredentialBinding, keyVersion?: number): Buffer {
  // JSON keeps field boundaries unambiguous for arbitrary id/header strings.
  return Buffer.from(
    JSON.stringify([
      `flowforge:credential-${purpose}:v1`,
      binding.organizationId,
      binding.credentialId,
      binding.type,
      binding.headerName,
      keyVersion ?? null
    ]),
    "utf8"
  )
}

function seal(key: Buffer, plaintext: Buffer, additionalData: Buffer): Buffer {
  const iv = randomBytes(CREDENTIAL_ENVELOPE_IV_BYTES)
  const cipher = createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: CREDENTIAL_ENVELOPE_TAG_BYTES
  })
  cipher.setAAD(additionalData)
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body])
}

function open(key: Buffer, sealed: Uint8Array, additionalData: Buffer): Buffer {
  const bytes = Buffer.from(sealed)
  if (bytes.length <= CREDENTIAL_ENVELOPE_IV_BYTES + CREDENTIAL_ENVELOPE_TAG_BYTES) {
    throw new CredentialVaultError("CREDENTIAL_DECRYPT_FAILED")
  }
  try {
    const iv = bytes.subarray(0, CREDENTIAL_ENVELOPE_IV_BYTES)
    const tag = bytes.subarray(
      CREDENTIAL_ENVELOPE_IV_BYTES,
      CREDENTIAL_ENVELOPE_IV_BYTES + CREDENTIAL_ENVELOPE_TAG_BYTES
    )
    const decipher = createDecipheriv("aes-256-gcm", key, iv, {
      authTagLength: CREDENTIAL_ENVELOPE_TAG_BYTES
    })
    decipher.setAAD(additionalData)
    decipher.setAuthTag(tag)
    return Buffer.concat([
      decipher.update(bytes.subarray(CREDENTIAL_ENVELOPE_IV_BYTES + CREDENTIAL_ENVELOPE_TAG_BYTES)),
      decipher.final()
    ])
  } catch {
    throw new CredentialVaultError("CREDENTIAL_DECRYPT_FAILED")
  }
}

function masterKey(keyring: CredentialKeyring, version: number): Buffer {
  const key = keyring.keys.get(version)
  if (!key) throw new CredentialVaultError("CREDENTIAL_KEY_UNAVAILABLE")
  return key
}

function unwrapDataKey(
  keyring: CredentialKeyring,
  binding: CredentialBinding,
  keyVersion: number,
  wrappedKey: Uint8Array
): Buffer {
  if (wrappedKey.length !== CREDENTIAL_WRAPPED_KEY_BYTES)
    throw new CredentialVaultError("CREDENTIAL_DECRYPT_FAILED")
  const dataKey = open(masterKey(keyring, keyVersion), wrappedKey, aad("dek", binding, keyVersion))
  if (dataKey.length !== CREDENTIAL_DATA_KEY_BYTES) {
    dataKey.fill(0)
    throw new CredentialVaultError("CREDENTIAL_DECRYPT_FAILED")
  }
  return dataKey
}

/** Encrypts a new or rotated secret under a fresh data key and the current master key. */
export function sealCredentialSecret(
  keyring: CredentialKeyring,
  binding: CredentialBinding,
  secret: string
): SealedCredential {
  const plaintext = Buffer.from(secret, "utf8")
  if (plaintext.length < 1 || plaintext.length > CREDENTIAL_SECRET_MAX_BYTES) {
    plaintext.fill(0)
    throw new CredentialVaultError("CREDENTIAL_SECRET_INVALID")
  }
  const dataKey = randomBytes(CREDENTIAL_DATA_KEY_BYTES)
  try {
    const keyVersion = keyring.currentVersion
    return {
      keyVersion,
      ciphertext: seal(dataKey, plaintext, aad("secret", binding)),
      wrappedKey: seal(masterKey(keyring, keyVersion), dataKey, aad("dek", binding, keyVersion))
    }
  } finally {
    dataKey.fill(0)
    plaintext.fill(0)
  }
}

/** Authenticates and decrypts. Any tamper, tenant/id/metadata mismatch or unknown key fails closed. */
export function openCredentialSecret(
  keyring: CredentialKeyring,
  binding: CredentialBinding,
  sealed: {
    keyVersion: number
    wrappedKey: Uint8Array
    ciphertext: Uint8Array
  }
): string {
  const dataKey = unwrapDataKey(keyring, binding, sealed.keyVersion, sealed.wrappedKey)
  let plaintext: Buffer | undefined
  try {
    plaintext = open(dataKey, sealed.ciphertext, aad("secret", binding))
    if (plaintext.length < 1 || plaintext.length > CREDENTIAL_SECRET_MAX_BYTES)
      throw new CredentialVaultError("CREDENTIAL_DECRYPT_FAILED")
    return plaintext.toString("utf8")
  } finally {
    dataKey.fill(0)
    plaintext?.fill(0)
  }
}

/**
 * Master-key rotation: re-seal only the data key under the current master key.
 * The secret ciphertext is untouched and never decrypted.
 */
export function rewrapCredentialDataKey(
  keyring: CredentialKeyring,
  binding: CredentialBinding,
  sealed: {
    keyVersion: number
    wrappedKey: Uint8Array
  }
): { keyVersion: number; wrappedKey: Buffer } {
  const dataKey = unwrapDataKey(keyring, binding, sealed.keyVersion, sealed.wrappedKey)
  try {
    const keyVersion = keyring.currentVersion
    return {
      keyVersion,
      wrappedKey: seal(masterKey(keyring, keyVersion), dataKey, aad("dek", binding, keyVersion))
    }
  } finally {
    dataKey.fill(0)
  }
}
