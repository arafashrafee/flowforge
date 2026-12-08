import { describe, expect, it } from "vitest";
import { inspect } from "node:util";
import { Writable } from "node:stream";
import { pino } from "pino";
import {
  CredentialVaultError,
  openCredentialSecret,
  parseCredentialKeyring,
  rewrapCredentialDataKey,
  sealCredentialSecret,
  type CredentialBinding,
} from "@flowforge/db/credential-envelope";
import { HttpCredentialHeader, resolveHttpCredential } from "../src/credentials/http-credential.js";
import { rewrapCredentialsToCurrentKey } from "../src/credentials/rewrap.js";

const KEY_A = "11".repeat(32);
const KEY_B = "22".repeat(32);
const SECRET = "sk_live_fixture_value_9f8e7d";
const keyring = parseCredentialKeyring({ CREDENTIAL_ENCRYPTION_KEY: KEY_A });
const binding: CredentialBinding = {
  organizationId: "7d1c8f0e-5b0a-4c39-9a51-0a8f0d1e2c3b",
  credentialId: "4f2b8a61-1c2d-4e3f-8a9b-0c1d2e3f4a5b",
  type: "API_KEY_HEADER",
  headerName: "X-API-Key",
};
const code = (fn: () => unknown) => {
  try { fn(); } catch (error) { return error instanceof CredentialVaultError ? error.code : "OTHER"; }
  return "NONE";
};
const flip = (bytes: Buffer, index: number) => { const copy = Buffer.from(bytes); copy[index]! ^= 0x01; return copy; };

describe("credential envelope", () => {
  it("round-trips and never stores plaintext bytes", () => {
    const sealed = sealCredentialSecret(keyring, binding, SECRET);
    expect(sealed.keyVersion).toBe(1);
    expect(sealed.wrappedKey).toHaveLength(60);
    expect(sealed.ciphertext.length).toBe(28 + Buffer.byteLength(SECRET));
    expect(sealed.ciphertext.includes(Buffer.from(SECRET))).toBe(false);
    expect(openCredentialSecret(keyring, binding, sealed)).toBe(SECRET);
    // Fresh data key and IV per seal.
    const again = sealCredentialSecret(keyring, binding, SECRET);
    expect(again.ciphertext.equals(sealed.ciphertext)).toBe(false);
    expect(again.wrappedKey.equals(sealed.wrappedKey)).toBe(false);
  });

  it.each([
    ["ciphertext body", (s: ReturnType<typeof sealCredentialSecret>) => ({ ...s, ciphertext: flip(s.ciphertext, s.ciphertext.length - 1) })],
    ["ciphertext tag", (s: ReturnType<typeof sealCredentialSecret>) => ({ ...s, ciphertext: flip(s.ciphertext, 14) })],
    ["ciphertext iv", (s: ReturnType<typeof sealCredentialSecret>) => ({ ...s, ciphertext: flip(s.ciphertext, 0) })],
    ["wrapped key", (s: ReturnType<typeof sealCredentialSecret>) => ({ ...s, wrappedKey: flip(s.wrappedKey, 40) })],
    ["truncated ciphertext", (s: ReturnType<typeof sealCredentialSecret>) => ({ ...s, ciphertext: s.ciphertext.subarray(0, 20) })],
    ["truncated wrapped key", (s: ReturnType<typeof sealCredentialSecret>) => ({ ...s, wrappedKey: s.wrappedKey.subarray(0, 59) })],
  ])("detects tampering with the %s", (_label, tamper) => {
    const sealed = sealCredentialSecret(keyring, binding, SECRET);
    expect(code(() => openCredentialSecret(keyring, binding, tamper(sealed)))).toBe("CREDENTIAL_DECRYPT_FAILED");
  });

  it.each([
    ["another tenant", { organizationId: "0b9f6c2e-3d4a-4b5c-8d6e-7f8091a2b3c4" }],
    ["another credential id", { credentialId: "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d" }],
    ["changed type", { type: "BEARER_TOKEN" as const, headerName: null }],
    ["changed header", { headerName: "Authorization" }],
  ])("binds ciphertext to its metadata (%s)", (_label, patch) => {
    const sealed = sealCredentialSecret(keyring, binding, SECRET);
    expect(code(() => openCredentialSecret(keyring, { ...binding, ...patch }, sealed))).toBe("CREDENTIAL_DECRYPT_FAILED");
  });

  it("rejects a wrong master key and an unknown or swapped key version", () => {
    const sealed = sealCredentialSecret(keyring, binding, SECRET);
    const other = parseCredentialKeyring({ CREDENTIAL_ENCRYPTION_KEY: KEY_B });
    expect(code(() => openCredentialSecret(other, binding, sealed))).toBe("CREDENTIAL_DECRYPT_FAILED");
    expect(code(() => openCredentialSecret(keyring, binding, { ...sealed, keyVersion: 2 }))).toBe("CREDENTIAL_KEY_UNAVAILABLE");
    const both = parseCredentialKeyring({ CREDENTIAL_ENCRYPTION_KEY: KEY_A, CREDENTIAL_ENCRYPTION_KEY_VERSION: "2",
      CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS: `1:${KEY_A}` });
    // Same key bytes, different version: the version is authenticated too.
    expect(code(() => openCredentialSecret(both, binding, { ...sealed, keyVersion: 2 }))).toBe("CREDENTIAL_DECRYPT_FAILED");
  });

  it("rotates the master key by rewrapping only the data key", () => {
    const sealed = sealCredentialSecret(keyring, binding, SECRET);
    const rotated = parseCredentialKeyring({ CREDENTIAL_ENCRYPTION_KEY: KEY_B, CREDENTIAL_ENCRYPTION_KEY_VERSION: "2",
      CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS: `1:${KEY_A}` });
    expect(openCredentialSecret(rotated, binding, sealed)).toBe(SECRET);
    const rewrapped = rewrapCredentialDataKey(rotated, binding, sealed);
    expect(rewrapped.keyVersion).toBe(2);
    const current = { ...sealed, ...rewrapped };
    const newOnly = parseCredentialKeyring({ CREDENTIAL_ENCRYPTION_KEY: KEY_B, CREDENTIAL_ENCRYPTION_KEY_VERSION: "2" });
    expect(openCredentialSecret(newOnly, binding, current)).toBe(SECRET);
    expect(code(() => openCredentialSecret(keyring, binding, current))).toBe("CREDENTIAL_KEY_UNAVAILABLE");
  });

  it("parses the keyring fail-closed", () => {
    expect(code(() => parseCredentialKeyring({}))).toBe("CREDENTIAL_VAULT_UNCONFIGURED");
    for (const env of [
      { CREDENTIAL_ENCRYPTION_KEY: "abc" },
      { CREDENTIAL_ENCRYPTION_KEY: "zz".repeat(32) },
      { CREDENTIAL_ENCRYPTION_KEY: KEY_A, CREDENTIAL_ENCRYPTION_KEY_VERSION: "0" },
      { CREDENTIAL_ENCRYPTION_KEY: KEY_A, CREDENTIAL_ENCRYPTION_KEY_VERSION: "v2" },
      { CREDENTIAL_ENCRYPTION_KEY: KEY_A, CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS: KEY_B },
      { CREDENTIAL_ENCRYPTION_KEY: KEY_A, CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS: `1:${KEY_B}` },
      { CREDENTIAL_ENCRYPTION_KEY: "00".repeat(32), NODE_ENV: "production" },
    ]) expect(code(() => parseCredentialKeyring(env))).toBe("CREDENTIAL_VAULT_MISCONFIGURED");
    expect(parseCredentialKeyring({ CREDENTIAL_ENCRYPTION_KEY: "00".repeat(32), NODE_ENV: "test" }).currentVersion).toBe(1);
  });

  it("rejects empty and oversized secrets and keeps errors static", () => {
    expect(code(() => sealCredentialSecret(keyring, binding, ""))).toBe("CREDENTIAL_SECRET_INVALID");
    expect(code(() => sealCredentialSecret(keyring, binding, "x".repeat(4097)))).toBe("CREDENTIAL_SECRET_INVALID");
    try {
      openCredentialSecret(keyring, { ...binding, credentialId: "other" }, sealCredentialSecret(keyring, binding, SECRET));
    } catch (error) {
      expect(String(error)).not.toContain(SECRET);
      expect((error as Error).message).toBe("CREDENTIAL_DECRYPT_FAILED");
      expect((error as Error).cause).toBeUndefined();
    }
  });
});

describe("worker credential holder and lookup", () => {
  it("redacts the decrypted value in JSON, strings, inspect and pino logs", () => {
    const credential = new HttpCredentialHeader("Authorization", `Bearer ${SECRET}`);
    expect(credential.header()).toEqual(["Authorization", `Bearer ${SECRET}`]);
    expect(JSON.stringify({ credential })).not.toContain(SECRET);
    expect(String(credential)).not.toContain(SECRET);
    expect(inspect({ credential }, { depth: 5, showHidden: true })).not.toContain(SECRET);
    expect(Object.keys(credential)).toEqual([]);
    let output = "";
    const logger = pino({ level: "info" }, new Writable({ write(chunk, _enc, done) { output += String(chunk); done(); } }));
    logger.info({ credential, nested: { credential } }, "attempt");
    expect(output).toContain("[REDACTED]");
    expect(output).not.toContain(SECRET);
  });

  const rowFor = (sealedBinding: CredentialBinding, secret = SECRET) => ({
    id: sealedBinding.credentialId, organizationId: sealedBinding.organizationId, type: sealedBinding.type,
    headerName: sealedBinding.headerName, ...sealCredentialSecret(keyring, sealedBinding, secret),
  });
  const clientWith = (row: ReturnType<typeof rowFor> | null) => {
    const calls: unknown[] = [];
    return { calls, client: { credential: { findFirst: async (args: { where: { id: string; organizationId: string } }) => {
      calls.push(args.where);
      return row && row.id === args.where.id && row.organizationId === args.where.organizationId ? row : null;
    } } } as never };
  };

  it("decrypts under the execution tenant and builds the header", async () => {
    const { client, calls } = clientWith(rowFor(binding));
    const credential = await resolveHttpCredential(binding.organizationId, binding.credentialId, { client, keyring });
    expect(credential.header()).toEqual(["X-API-Key", SECRET]);
    expect(calls).toEqual([{ id: binding.credentialId, organizationId: binding.organizationId }]);
    const bearer = { ...binding, type: "BEARER_TOKEN" as const, headerName: null };
    const resolved = await resolveHttpCredential(bearer.organizationId, bearer.credentialId, { client: clientWith(rowFor(bearer)).client, keyring });
    expect(resolved.header()).toEqual(["Authorization", `Bearer ${SECRET}`]);
  });

  it("fails with one static code for foreign, tampered, injected or unconfigured credentials", async () => {
    const expectUnavailable = (promise: Promise<unknown>) => expect(promise).rejects.toMatchObject({ code: "CREDENTIAL_UNAVAILABLE", message: "HTTP credential is unavailable." });
    const row = rowFor(binding);
    await expectUnavailable(resolveHttpCredential("0b9f6c2e-3d4a-4b5c-8d6e-7f8091a2b3c4", binding.credentialId, { client: clientWith(row).client, keyring }));
    await expectUnavailable(resolveHttpCredential(binding.organizationId, "not-a-uuid", { client: clientWith(row).client, keyring }));
    await expectUnavailable(resolveHttpCredential(binding.organizationId, binding.credentialId,
      { client: clientWith({ ...row, ciphertext: flip(row.ciphertext, 20) }).client, keyring }));
    await expectUnavailable(resolveHttpCredential(binding.organizationId, binding.credentialId,
      { client: clientWith({ ...row, headerName: "X-Other" }).client, keyring }));
    // A row sealed with header-injection bytes by a hostile DB writer is still refused.
    await expectUnavailable(resolveHttpCredential(binding.organizationId, binding.credentialId,
      { client: clientWith(rowFor(binding, "ok\r\nX-Injected: 1")).client, keyring }));
    const original = process.env.CREDENTIAL_ENCRYPTION_KEY;
    delete process.env.CREDENTIAL_ENCRYPTION_KEY;
    try {
      await expectUnavailable(resolveHttpCredential(binding.organizationId, binding.credentialId, { client: clientWith(row).client }));
    } finally {
      if (original !== undefined) process.env.CREDENTIAL_ENCRYPTION_KEY = original;
    }
  });

  it("rewraps rows to the current key version with fenced updates", async () => {
    const rows = [rowFor(binding), rowFor({ ...binding, credentialId: "5f2b8a61-1c2d-4e3f-8a9b-0c1d2e3f4a5b" })];
    rows.push({ ...rowFor({ ...binding, credentialId: "6f2b8a61-1c2d-4e3f-8a9b-0c1d2e3f4a5b" }), wrappedKey: Buffer.alloc(60) });
    const updates: { where: { id: string; keyVersion: number }; data: { keyVersion: number; wrappedKey: Buffer } }[] = [];
    const client = { credential: {
      findMany: async (args: { where: { id?: { gt: string } } }) => rows.filter((row) => !args.where.id || row.id > args.where.id.gt),
      updateMany: async (args: (typeof updates)[number]) => { updates.push(args); return { count: 1 }; },
    } } as never;
    const rotated = parseCredentialKeyring({ CREDENTIAL_ENCRYPTION_KEY: KEY_B, CREDENTIAL_ENCRYPTION_KEY_VERSION: "2",
      CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS: `1:${KEY_A}` });
    const result = await rewrapCredentialsToCurrentKey(rotated, client, 10);
    expect(result).toEqual({ rewrapped: 2, failedIds: ["6f2b8a61-1c2d-4e3f-8a9b-0c1d2e3f4a5b"] });
    expect(updates.every((update) => update.where.keyVersion === 1 && update.data.keyVersion === 2)).toBe(true);
    const first = updates[0]!;
    expect(openCredentialSecret(rotated, binding, { ...rows[0]!, ...first.data })).toBe(SECRET);
  });
});
