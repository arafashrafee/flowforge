/**
 * Dependency-free so the network-isolated egress executor can hold a
 * credential without importing the database client.
 */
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
