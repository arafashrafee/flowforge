import { db } from "@flowforge/db";
import {
  openCredentialSecret,
  parseCredentialKeyring,
  type CredentialKeyring,
} from "@flowforge/db/credential-envelope";
import { credentialHeaderNameSchema, credentialIdSchema, credentialSecretSchema } from "@flowforge/validation";
import { WorkflowRunError } from "../processors/workflow-graph-runner.js";

const REDACTED = "[REDACTED]";

/**
 * Decrypted HTTP credential held only in worker memory for one attempt.
 * The value lives in a private field; JSON, string and inspect conversions are
 * redacted so it cannot reach logs, job results, checkpoints or errors by accident.
 */
export class HttpCredentialHeader {
  readonly #name: string;
  readonly #value: string;

  constructor(name: string, value: string) {
    this.#name = name;
    this.#value = value;
    Object.freeze(this);
  }

  /** Trusted transport only, immediately before request headers are written. */
  header(): readonly [string, string] {
    return [this.#name, this.#value];
  }

  toJSON(): string { return REDACTED; }
  toString(): string { return REDACTED; }
  [Symbol.for("nodejs.util.inspect.custom")](): string { return `HttpCredentialHeader ${REDACTED}`; }
}

type CredentialClient = Pick<typeof db, "credential">;

const unavailable = () => new WorkflowRunError("CREDENTIAL_UNAVAILABLE", "HTTP credential is unavailable.");

/**
 * Tenant-bound lookup and decryption. `organizationId` must come from the
 * fenced execution row, never from workflow JSON or queue data. A missing,
 * foreign, tampered or undecryptable credential fails with one static code so
 * callers cannot probe other tenants' ids.
 */
export async function resolveHttpCredential(
  organizationId: string,
  credentialId: string,
  options: { client?: CredentialClient; keyring?: CredentialKeyring } = {},
): Promise<HttpCredentialHeader> {
  if (!credentialIdSchema.safeParse(credentialId).success) throw unavailable();
  try {
    const keyring = options.keyring ?? parseCredentialKeyring(process.env);
    const row = await (options.client ?? db).credential.findFirst({
      where: { id: credentialId, organizationId },
      select: { id: true, organizationId: true, type: true, headerName: true, keyVersion: true, wrappedKey: true, ciphertext: true },
    });
    if (!row || row.organizationId !== organizationId) throw unavailable();
    const secret = openCredentialSecret(keyring, {
      organizationId: row.organizationId,
      credentialId: row.id,
      type: row.type,
      headerName: row.headerName,
    }, row);
    // Re-validate after decryption: a DB writer must not smuggle header injection.
    if (!credentialSecretSchema.safeParse(secret).success) throw unavailable();
    if (row.type === "BEARER_TOKEN") {
      if (row.headerName !== null) throw unavailable();
      return new HttpCredentialHeader("Authorization", `Bearer ${secret}`);
    }
    const headerName = credentialHeaderNameSchema.safeParse(row.headerName);
    if (!headerName.success || headerName.data !== row.headerName) throw unavailable();
    return new HttpCredentialHeader(headerName.data, secret);
  } catch {
    // Static outcome only: vault, driver and crypto errors never propagate.
    throw unavailable();
  }
}
