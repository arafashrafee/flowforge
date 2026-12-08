import { z } from "zod"

/** Client-safe credential input schemas (no crypto). Plaintext is write-only. */
export const credentialTypeSchema = z.enum(["BEARER_TOKEN", "API_KEY_HEADER"])
export type CredentialType = z.infer<typeof credentialTypeSchema>

export const MAX_CREDENTIAL_SECRET_BYTES = 4096

export const credentialIdSchema = z.string().uuid()

export const credentialNameSchema = z
  .string()
  .trim()
  .min(1, "Name is required.")
  .max(80)
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value), "Name contains unsupported characters.")

/**
 * HTTP field-name token. Fixed transport headers and hop-by-hop/framing
 * headers cannot be overridden by a tenant credential.
 */
const reservedHeaderNames = new Set([
  "host",
  "accept",
  "accept-encoding",
  "user-agent",
  "connection",
  "content-length",
  "content-type",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "keep-alive",
  "expect",
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip"
])
export const credentialHeaderNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/, "Enter a valid HTTP header name.")
  .refine((value) => {
    const name = value.toLowerCase()
    return !reservedHeaderNames.has(name) && !name.startsWith("proxy-") && !name.startsWith("sec-")
  }, "This header name is reserved.")

/** Header-safe visible ASCII; no CR/LF/control characters, no edge whitespace. */
export const credentialSecretSchema = z
  .string()
  .min(1, "Secret is required.")
  .max(MAX_CREDENTIAL_SECRET_BYTES, "Secret is too long.")
  .regex(
    /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/,
    "Secret must be printable ASCII without line breaks or surrounding spaces."
  )

export const createCredentialSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("BEARER_TOKEN"),
      name: credentialNameSchema,
      secret: credentialSecretSchema
    })
    .strict(),
  z
    .object({
      type: z.literal("API_KEY_HEADER"),
      name: credentialNameSchema,
      headerName: credentialHeaderNameSchema,
      secret: credentialSecretSchema
    })
    .strict()
])
export type CreateCredentialInput = z.infer<typeof createCredentialSchema>

export const rotateCredentialSchema = z.object({ secret: credentialSecretSchema }).strict()

/** Safe metadata DTO. Never contains ciphertext, wrapped keys or plaintext. */
export type CredentialMetadata = {
  id: string
  name: string
  type: CredentialType
  headerName: string | null
  createdAt: string
  updatedAt: string
  rotatedAt: string | null
}
