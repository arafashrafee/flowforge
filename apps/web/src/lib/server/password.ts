import { hash, verify } from "@node-rs/argon2";

/**
 * Argon2id password hashing (Phase 1A credential storage).
 *
 * Parameters follow the current OWASP Password Storage Cheat Sheet
 * recommendation for Argon2id: m=19456 KiB (19 MiB), t=2, p=1.
 *
 * The salt and these parameters are embedded in the returned PHC string
 * (e.g. `$argon2id$v=19$m=19456,t=2,p=1$…`), so verifications always use the
 * parameters the hash was created with — future tunings remain compatible.
 */
const ARGON2_PARAMS = {
  /** 19 MiB of memory per hash — OWASP minimum for Argon2id. */
  memoryCost: 19456,
  /** Two passes. */
  timeCost: 2,
  /** Single lane. */
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_PARAMS);
}

export function verifyPassword(
  storedHash: string,
  password: string,
): Promise<boolean> {
  // A malformed/garbage stored hash must read as "wrong password", never
  // crash the login path — the caller treats boolean false as invalid.
  return verify(storedHash, password, ARGON2_PARAMS).catch(() => false);
}
