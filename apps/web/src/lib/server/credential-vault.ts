import {
  CredentialVaultError,
  parseCredentialKeyring,
  sealCredentialSecret,
  type CredentialBinding,
  type CredentialKeyring,
  type SealedCredential
} from "@flowforge/db/credential-envelope"

/**
 * Server-only access to the credential master keyring (Phase 6B). The key
 * comes from the deployment environment, never from the database or a request.
 * The keyring is parsed lazily so builds and pages that never touch credentials
 * do not require it; malformed configuration fails closed on first use.
 */
let cached: { source: string; keyring: CredentialKeyring } | null = null

export function loadCredentialKeyring(): CredentialKeyring {
  const env = {
    CREDENTIAL_ENCRYPTION_KEY: process.env.CREDENTIAL_ENCRYPTION_KEY,
    CREDENTIAL_ENCRYPTION_KEY_VERSION: process.env.CREDENTIAL_ENCRYPTION_KEY_VERSION,
    CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS: process.env.CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS,
    NODE_ENV: process.env.NODE_ENV
  }
  const source = JSON.stringify(env)
  if (cached?.source === source) return cached.keyring
  const keyring = parseCredentialKeyring(env)
  cached = { source, keyring }
  return keyring
}

export function sealSecret(binding: CredentialBinding, secret: string): SealedCredential {
  return sealCredentialSecret(loadCredentialKeyring(), binding, secret)
}

export function isCredentialVaultError(error: unknown): error is CredentialVaultError {
  return error instanceof CredentialVaultError
}
