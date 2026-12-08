import { afterEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { HttpCredentialHeader } from "../src/credentials/credential-header.js";
import { HttpTargetPolicyError } from "../src/http/target-policy.js";
import { createEgressServer, type EgressTransport } from "../src/egress/server.js";
import { checkEgressExecutor, createEgressTransport } from "../src/egress/client.js";
import { configureHttpExecution } from "../src/egress/bootstrap.js";
import {
  EGRESS_ATTEMPT_PATH, EGRESS_HEADERS, EGRESS_MAX_BODY_BYTES, parseEgressSecret, signEgressRequest,
  signEgressResponse, verifyEgressRequest, verifyEgressResponse,
} from "../src/egress/protocol.js";
import type { Logger } from "../src/logger.js";
import type { HttpExecutionRequest } from "@flowforge/validation";

const SECRET = parseEgressSecret("s".repeat(48));
const OTHER = parseEgressSecret("o".repeat(48));
const request: HttpExecutionRequest = { kind: "httpRequest", method: "GET", url: "https://api.example.com/health", headers: [], body: "" };
const metadata = { statusCode: 200, ok: true, durationMs: 12, bytesReceived: 7 };
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  })));
});

async function listen(server: http.Server): Promise<string> {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function executor(transport: EgressTransport, extra: { maxConcurrent?: number } = {}) {
  return listen(createEgressServer({ secret: SECRET, transport, ...extra }));
}

function signedHeaders(body: string, nonce = "n".repeat(32), timestamp = String(Date.now()), secret = SECRET) {
  return {
    "content-type": "application/json",
    [EGRESS_HEADERS.timestamp]: timestamp,
    [EGRESS_HEADERS.nonce]: nonce,
    [EGRESS_HEADERS.signature]: signEgressRequest(secret, timestamp, nonce, body),
  };
}

function raw(base: string, init: { method?: string; headers?: Record<string, string>; body?: string; path?: string } = {}) {
  return fetch(`${base}${init.path ?? EGRESS_ATTEMPT_PATH}`, {
    method: init.method ?? "POST",
    ...(init.headers ? { headers: init.headers } : {}),
    ...(init.body !== undefined ? { body: init.body } : {}),
  });
}

const signal = () => new AbortController().signal;

describe("egress protocol", () => {
  it("rejects short or whitespace secrets", () => {
    expect(() => parseEgressSecret(undefined)).toThrow();
    expect(() => parseEgressSecret("short")).toThrow();
    expect(() => parseEgressSecret(`${"a".repeat(40)} b`)).toThrow();
  });

  it("verifies a signed request and rejects tampering, skew and malformed headers", () => {
    const now = Date.now();
    const body = JSON.stringify({ version: 1, request });
    const nonce = "abcdefghijklmnopqrstuvwxyz";
    const timestamp = String(now);
    const signature = signEgressRequest(SECRET, timestamp, nonce, body);
    expect(verifyEgressRequest(SECRET, { timestamp, nonce, signature }, body, now)).toEqual({ ok: true, nonce });
    expect(verifyEgressRequest(SECRET, { timestamp, nonce, signature }, `${body} `, now).ok).toBe(false);
    expect(verifyEgressRequest(OTHER, { timestamp, nonce, signature }, body, now).ok).toBe(false);
    expect(verifyEgressRequest(SECRET, { timestamp, nonce, signature }, body, now + 31_000).ok).toBe(false);
    expect(verifyEgressRequest(SECRET, { timestamp, nonce: "short", signature }, body, now).ok).toBe(false);
    expect(verifyEgressRequest(SECRET, { timestamp, nonce, signature: signature.toUpperCase() }, body, now).ok).toBe(false);
    expect(verifyEgressRequest(SECRET, { nonce, signature }, body, now).ok).toBe(false);
  });

  it("binds responses to the request nonce and status", () => {
    const body = JSON.stringify({ ok: true, metadata });
    const signature = signEgressResponse(SECRET, "nonce-a-0123456789abcdef", 200, body);
    expect(verifyEgressResponse(SECRET, "nonce-a-0123456789abcdef", 200, body, signature)).toBe(true);
    expect(verifyEgressResponse(SECRET, "nonce-b-0123456789abcdef", 200, body, signature)).toBe(false);
    expect(verifyEgressResponse(SECRET, "nonce-a-0123456789abcdef", 201, body, signature)).toBe(false);
    expect(verifyEgressResponse(SECRET, "nonce-a-0123456789abcdef", 200, body, undefined)).toBe(false);
  });
});

describe("egress executor and worker client", () => {
  it("round-trips an attempt and returns metadata only", async () => {
    const transport = vi.fn<EgressTransport>(async () => metadata);
    const base = await executor(transport);
    const send = createEgressTransport({ url: base, secret: SECRET });
    await expect(send(request, signal())).resolves.toEqual(metadata);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0]![0]).toEqual(request);
    expect(transport.mock.calls[0]![2]).toBeUndefined();
  });

  it("delivers the credential to the executor transport as a redacting holder", async () => {
    let seen: HttpCredentialHeader | undefined;
    const base = await executor(async (_request, _signal, credential) => { seen = credential; return metadata; });
    const send = createEgressTransport({ url: base, secret: SECRET });
    await send(request, signal(), new HttpCredentialHeader("Authorization", "Bearer secret-token-value"));
    expect(seen).toBeInstanceOf(HttpCredentialHeader);
    expect(seen!.header()).toEqual(["Authorization", "Bearer secret-token-value"]);
    expect(JSON.stringify({ seen })).not.toContain("secret-token-value");
  });

  it("maps executor policy failures to the same static error codes", async () => {
    const base = await executor(async () => { throw new HttpTargetPolicyError("HTTP_TARGET_NOT_ALLOWED"); });
    const send = createEgressTransport({ url: base, secret: SECRET });
    await expect(send(request, signal())).rejects.toMatchObject({ name: "HttpTargetPolicyError", code: "HTTP_TARGET_NOT_ALLOWED" });
  });

  it("never echoes unexpected transport errors", async () => {
    const base = await executor(async () => { throw new Error("boom https://api.example.com/?token=leak"); });
    const send = createEgressTransport({ url: base, secret: SECRET });
    const error = await send(request, signal()).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "HTTP_CONNECTION_REJECTED" });
    expect(String((error as Error).message)).not.toContain("leak");
  });

  it("rejects a worker with the wrong secret before any outbound attempt", async () => {
    const transport = vi.fn<EgressTransport>(async () => metadata);
    const base = await executor(transport);
    const send = createEgressTransport({ url: base, secret: OTHER });
    await expect(send(request, signal())).rejects.toThrow("EGRESS_REJECTED");
    expect(transport).not.toHaveBeenCalled();
  });

  it("refuses replayed requests", async () => {
    const transport = vi.fn<EgressTransport>(async () => metadata);
    const base = await executor(transport);
    const body = JSON.stringify({ version: 1, request });
    const headers = signedHeaders(body, "replay-nonce-0123456789abcdef");
    expect((await raw(base, { headers, body })).status).toBe(200);
    expect((await raw(base, { headers, body })).status).toBe(401);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("refuses stale timestamps", async () => {
    const transport = vi.fn<EgressTransport>(async () => metadata);
    const base = await executor(transport);
    const body = JSON.stringify({ version: 1, request });
    const response = await raw(base, { headers: signedHeaders(body, undefined, String(Date.now() - 60_000)), body });
    expect(response.status).toBe(401);
    expect(transport).not.toHaveBeenCalled();
  });

  it("enforces method, path, content type, size and envelope shape", async () => {
    const transport = vi.fn<EgressTransport>(async () => metadata);
    const base = await executor(transport);
    expect((await raw(base, { method: "GET" })).status).toBe(405);
    expect((await raw(base, { path: "/other" })).status).toBe(404);
    expect((await raw(base, { headers: { "content-type": "text/plain" }, body: "x" })).status).toBe(415);
    const big = JSON.stringify({ version: 1, request: { pad: "x".repeat(EGRESS_MAX_BODY_BYTES) } });
    expect((await raw(base, { headers: signedHeaders(big, "big-nonce-0123456789abcdef"), body: big })).status).toBe(413);
    const extra = JSON.stringify({ version: 1, request, proxy: "http://evil" });
    expect((await raw(base, { headers: signedHeaders(extra, "extra-nonce-0123456789abcd"), body: extra })).status).toBe(400);
    const badHeader = JSON.stringify({ version: 1, request, credential: { name: "X-Key", value: "a\r\nInjected: 1" } });
    expect((await raw(base, { headers: signedHeaders(badHeader, "crlf-nonce-0123456789abcde"), body: badHeader })).status).toBe(400);
    expect(transport).not.toHaveBeenCalled();
    expect((await raw(base, { method: "GET", path: "/healthz" })).status).toBe(200);
  });

  it("caps concurrent attempts", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const base = await executor(async () => { await gate; return metadata; }, { maxConcurrent: 1 });
    const send = createEgressTransport({ url: base, secret: SECRET });
    const first = send(request, signal());
    let attempt = 0;
    await vi.waitFor(async () => {
      const body = JSON.stringify({ version: 1, request });
      attempt += 1;
      const response = await raw(base, { headers: signedHeaders(body, `cap-nonce-${attempt}-0123456789abcdef`), body });
      expect(response.status).toBe(503);
    });
    release();
    await expect(first).resolves.toEqual(metadata);
  });

  it("cancels the outbound attempt when the worker aborts", async () => {
    let outbound: AbortSignal | undefined;
    const base = await executor((_request, attemptSignal) => {
      outbound = attemptSignal;
      return new Promise((_resolve, reject) => attemptSignal.addEventListener("abort", () => reject(new HttpTargetPolicyError("HTTP_ABORTED"))));
    });
    const controller = new AbortController();
    const send = createEgressTransport({ url: base, secret: SECRET });
    const pending = send(request, controller.signal);
    await vi.waitFor(() => expect(outbound).toBeDefined());
    controller.abort();
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(outbound!.aborted).toBe(true));
  });

  it("rejects unsigned or mis-bound replies from an impostor", async () => {
    const impostor = http.createServer((_req, res) => {
      const body = JSON.stringify({ ok: true, metadata });
      res.writeHead(200, { "content-type": "application/json", [EGRESS_HEADERS.signature]: signEgressResponse(SECRET, "other-nonce-0123456789abc", 200, body) });
      res.end(body);
    });
    const base = await listen(impostor);
    const send = createEgressTransport({ url: base, secret: SECRET });
    await expect(send(request, signal())).rejects.toThrow("EGRESS_REJECTED");
  });

  it("rejects executor URLs with paths, queries or credentials", () => {
    expect(() => createEgressTransport({ url: "http://egress:8790/v1", secret: SECRET })).toThrow();
    expect(() => createEgressTransport({ url: "http://user:pw@egress:8790", secret: SECRET })).toThrow();
    expect(() => createEgressTransport({ url: "ftp://egress", secret: SECRET })).toThrow();
  });

  it("health probe reports reachability", async () => {
    const base = await executor(async () => metadata);
    await expect(checkEgressExecutor({ url: base, secret: SECRET })).resolves.toBe(true);
    await expect(checkEgressExecutor({ url: "http://127.0.0.1:9", secret: SECRET }, 500)).resolves.toBe(false);
  });
});

describe("worker HTTP bootstrap", () => {
  const logger = { info: vi.fn() } as unknown as Logger;
  const targets = JSON.stringify(["https://api.example.com/health"]);
  const enabled = { HTTP_EXECUTION_ENABLED: "true", EGRESS_EXECUTOR_URL: "http://egress:8790",
    EGRESS_SHARED_SECRET: "s".repeat(48), HTTP_EXECUTION_ALLOWED_TARGETS: targets };

  it("stays disabled unless the flag is exactly true", async () => {
    const probe = vi.fn(async () => true);
    await expect(configureHttpExecution({}, logger, probe)).resolves.toBeUndefined();
    await expect(configureHttpExecution({ ...enabled, HTTP_EXECUTION_ENABLED: "1" }, logger, probe)).resolves.toBeUndefined();
    expect(probe).not.toHaveBeenCalled();
  });

  it("fails closed on missing or invalid prerequisites", async () => {
    const probe = vi.fn(async () => true);
    await expect(configureHttpExecution({ ...enabled, EGRESS_EXECUTOR_URL: "" }, logger, probe)).rejects.toThrow();
    await expect(configureHttpExecution({ ...enabled, EGRESS_SHARED_SECRET: "short" }, logger, probe)).rejects.toThrow();
    await expect(configureHttpExecution({ ...enabled, HTTP_EXECUTION_ALLOWED_TARGETS: "[]" }, logger, probe)).rejects.toThrow();
    await expect(configureHttpExecution({ ...enabled, HTTP_EXECUTION_ALLOWED_TARGETS: "not json" }, logger, probe)).rejects.toThrow();
    await expect(configureHttpExecution(enabled, logger, async () => false)).rejects.toThrow(/unreachable/);
  });

  it("returns the guarded execution processor when everything holds", async () => {
    const processor = await configureHttpExecution(enabled, logger, async () => true);
    expect(typeof processor).toBe("function");
  });
});

describe("egress executor entrypoint", () => {
  const entry = fileURLToPath(new URL("../src/egress/main.ts", import.meta.url));
  const run = (env: Record<string, string>) => spawnSync(process.execPath, ["--import", "tsx", entry], {
    env: { PATH: process.env.PATH ?? "", LOG_LEVEL: "fatal", ...env }, encoding: "utf8", timeout: 20_000,
  });

  it("refuses to start while holding control-plane secrets", () => {
    const result = run({ EGRESS_SHARED_SECRET: "s".repeat(48), HTTP_EXECUTION_ALLOWED_TARGETS: JSON.stringify(["https://api.example.com/"]),
      DATABASE_URL: "postgresql://u:p@db:5432/x" });
    expect(result.status).toBe(1);
  });

  it("refuses to start with an empty allowlist", () => {
    const result = run({ EGRESS_SHARED_SECRET: "s".repeat(48) });
    expect(result.status).toBe(1);
  });
});
