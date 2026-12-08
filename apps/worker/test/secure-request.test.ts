import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import net from "node:net";
import tls from "node:tls";
import http from "node:http";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import dns from "node:dns/promises";
import { createSecureHttpTransport } from "../src/http/secure-request.js";
import { HttpCredentialHeader } from "../src/credentials/http-credential.js";

const url = "http://api.example.com/health";
const request = { kind: "httpRequest", method: "GET", url, headers: [], body: "" };
const realConnect = net.connect;
const realTlsConnect = tls.connect;
const servers: net.Server[] = [];
const sockets: net.Socket[] = [];
let answers4 = ["93.184.216.34"];
let answers6: string[] = [];
const resolve4 = vi.fn(async () => answers4);
const resolve6 = vi.fn(async () => answers6);
const cancel = vi.fn();
beforeEach(() => {
  answers4 = ["93.184.216.34"]; answers6 = [];
  resolve4.mockImplementation(async () => answers4);
  resolve6.mockImplementation(async () => answers6);
  vi.spyOn(dns, "Resolver").mockImplementation(() => ({ resolve4, resolve6, cancel }) as unknown as dns.Resolver);
});
afterEach(async () => {
  vi.useRealTimers();
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllEnvs();
});
async function fixture(response: string | ((socket: net.Socket, raw: string) => void), peer?: string) {
  const requests: string[] = [];
  const server = net.createServer((socket) => {
    sockets.push(socket); socket.on("error", () => {});
    let raw = "";
    socket.on("data", (chunk) => {
      raw += chunk.toString();
      if (!raw.includes("\r\n\r\n") || requests.length) return;
      requests.push(raw);
      if (typeof response === "string") socket.end(response);
      else response(socket, raw);
    });
  });
  servers.push(server); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture address missing");
  const connect = vi.spyOn(net, "connect").mockImplementation(((options: net.NetConnectOpts) => {
    const socket = realConnect({ host: "127.0.0.1", port: address.port });
    sockets.push(socket);
    Object.defineProperty(socket, "remoteAddress", { configurable: true, get: () => peer ?? (options as net.TcpNetConnectOpts).host });
    return socket;
  }) as typeof net.connect);
  return { requests, connect };
}
const send = (target = url, signal?: AbortSignal) => createSecureHttpTransport({ allowedTargets: [target] })({ ...request, url: target }, signal);
const rejected = (value: Promise<unknown>, code: string) => expect(value).rejects.toMatchObject({ code });

it("rejects unsupported raw options before DNS or sockets", async () => {
  const resolve = vi.spyOn(dns, "Resolver");
  const connect = vi.spyOn(net, "connect");
  await expect(createSecureHttpTransport({ allowedTargets: [url] })({ ...request, proxy: "SECRET" }))
    .rejects.toMatchObject({ code: "HTTP_REQUEST_UNSUPPORTED" });
  expect(resolve).not.toHaveBeenCalled();
  expect(connect).not.toHaveBeenCalled();
});

describe("direct bounded exchange", () => {
  it.each([200, 204, 299, 400, 429, 500, 599])("returns metadata only for completed status %i without retry", async (status) => {
    const body = status === 204 ? "" : "SECRET_BODY";
    const f = await fixture(`HTTP/1.1 ${status} status\r\nContent-Length: ${body.length}\r\nX-Secret: PRIVATE\r\n\r\n${body}`);
    const result = await send();
    expect(result).toEqual({ statusCode: status, ok: status < 300, bytesReceived: body.length, durationMs: expect.any(Number) });
    expect(Object.isFrozen(result)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/SECRET|PRIVATE|example/);
    expect(f.connect).toHaveBeenCalledTimes(1);
    expect(f.connect.mock.calls[0]?.[0]).toMatchObject({ host: "93.184.216.34", family: 4, port: 80, autoSelectFamily: false });
    expect(resolve4).toHaveBeenCalledWith("api.example.com.");
    expect(resolve6).toHaveBeenCalledWith("api.example.com.");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(f.requests).toEqual(["GET /health HTTP/1.1\r\nHost: api.example.com\r\nAccept: application/json\r\nAccept-Encoding: identity\r\nUser-Agent: FlowForge\r\nConnection: close\r\n\r\n"]);
  });
  it("connects to a validated IPv6 literal without family fallback", async () => {
    answers4 = []; answers6 = ["2606:4700:4700::1111"];
    const f = await fixture("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
    await send();
    expect(f.connect.mock.calls[0]?.[0]).toMatchObject({ host: answers6[0], family: 6, autoSelectFamily: false });
  });
  it("checks actual peer before sending any HTTP bytes", async () => {
    const f = await fixture("", "127.0.0.1");
    await rejected(send(), "HTTP_PEER_MISMATCH");
    expect(f.requests).toHaveLength(0);
  });
  it("rejects another public peer as well", async () => {
    const f = await fixture("", "8.8.8.8");
    await rejected(send(), "HTTP_PEER_MISMATCH"); expect(f.requests).toHaveLength(0);
  });
  it("resolves freshly and fails closed on rebinding on the next call", async () => {
    const f = await fixture("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
    await send(); answers4 = ["127.0.0.1"];
    await rejected(send(), "HTTP_DNS_INVALID"); expect(f.connect).toHaveBeenCalledTimes(1);
  });
  it.each([["93.184.216.34", "10.0.0.1"], [], Array(17).fill("8.8.8.8")])("rejects unsafe DNS sets %j before connect", async (...values) => {
    answers4 = values as string[];
    const connect = vi.spyOn(net, "connect");
    await rejected(send(), "HTTP_DNS_INVALID"); expect(connect).not.toHaveBeenCalled();
  });
  it("ignores proxy environment and global agents", async () => {
    for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) vi.stubEnv(name, "http://127.0.0.1:1");
    vi.stubEnv("NO_PROXY", ""); vi.stubEnv("NODE_USE_ENV_PROXY", "1");
    const f = await fixture("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
    await send(); expect(f.connect).toHaveBeenCalledTimes(1);
  });
  it.each([301, 302, 304, 307, 308])("never follows redirect status %i", async (status) => {
    const f = await fixture(`HTTP/1.1 ${status} Redirect\r\nLocation: http://169.254.169.254/SECRET\r\nContent-Length: 0\r\n\r\n`);
    await rejected(send(), "HTTP_REDIRECT_BLOCKED"); expect(f.connect).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n", "HTTP_RESPONSE_INVALID"],
    ["HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 0\r\n\r\n", "HTTP_RESPONSE_INVALID"],
    ["HTTP/1.1 200 OK\r\nContent-Length: 65537\r\n\r\n", "HTTP_BODY_TOO_LARGE"],
    ["HTTP/1.1 200 OK\r\nContent-Length: 20\r\n\r\nshort", "HTTP_RESPONSE_INVALID"],
    ["HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n0\r\nX-Secret: SECRET\r\n\r\n", "HTTP_RESPONSE_INVALID"],
    ["HTTP/1.1 200 OK\r\nTrailer: X-Secret\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n", "HTTP_RESPONSE_INVALID"],
    ["HTTP/1.1 200 OK\r\nContent-Length: 0\r\nContent-Length: 0\r\n\r\n", "HTTP_RESPONSE_INVALID"],
    ["HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Length: 0\r\n\r\n", "HTTP_RESPONSE_INVALID"],
    ["HTTP/1.1 200 OK\r\nX-Large: " + "x".repeat(16385) + "\r\n\r\n", "HTTP_HEADERS_TOO_LARGE"],
    ["HTTP/1.1 200 OK\r\n" + Array.from({length: 33}, (_, i) => `X-${i}: x\r\n`).join("") + "\r\n", "HTTP_HEADERS_TOO_LARGE"],
    ["HTTP/1.1 103 Early Hints\r\n\r\n".repeat(5) + "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n", "HTTP_RESPONSE_INVALID"],
  ])("rejects unsafe framing/limits case %#", async (raw, code) => {
    const f = await fixture(raw); await rejected(send(), code); expect(f.connect).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])("caps streamed body with chunked=%s", async (chunked) => {
    const body = "x".repeat(65537);
    await fixture(chunked ? `HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n${body.length.toString(16)}\r\n${body}\r\n0\r\n\r\n` : `HTTP/1.1 200 OK\r\n\r\n${body}`);
    await rejected(send(), "HTTP_BODY_TOO_LARGE");
  });
  it("accepts the exact body limit and four informational responses", async () => {
    await fixture("HTTP/1.1 103 Early Hints\r\n\r\n".repeat(4) + "HTTP/1.1 200 OK\r\nContent-Length: 65536\r\n\r\n" + "x".repeat(65536));
    expect((await send()).bytesReceived).toBe(65536);
  });
  it("sanitizes synchronous connection failures without raw cause or logging", async () => {
    vi.spyOn(net, "connect").mockImplementation(() => { throw new Error("SECRET_URL_PASSWORD"); });
    const log = vi.spyOn(console, "error");
    const error = await send().catch((error: unknown) => error);
    expect(error).toMatchObject({ code: "HTTP_CONNECTION_REJECTED" });
    expect(JSON.stringify(error)).not.toContain("SECRET");
    expect(error).not.toHaveProperty("cause"); expect(log).not.toHaveBeenCalled();
  });
  it("cancels before DNS", async () => {
    const controller = new AbortController(); controller.abort(new Error("SECRET"));
    await rejected(send(url, controller.signal), "HTTP_ABORTED"); expect(resolve4).not.toHaveBeenCalled();
  });
});

const tlsUrl = "https://api.example.com/health";
async function tlsFixture(trust = true, tlsPeer = "93.184.216.34", response: string | ((socket: net.Socket) => void) = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n") {
  const key = readFileSync(new URL("fixtures/http-transport/key.pem", import.meta.url));
  const cert = readFileSync(new URL("fixtures/http-transport/cert.pem", import.meta.url));
  const seen: { sni: string[]; requests: string[] } = { sni: [], requests: [] };
  const server = tls.createServer({ key, cert, ALPNProtocols: ["http/1.1"],
    SNICallback: (hostname, done) => { seen.sni.push(hostname); done(null, tls.createSecureContext({ key, cert })); } }, (socket) => {
    sockets.push(socket); socket.on("error", () => {});
    socket.on("data", (chunk) => {
      seen.requests.push(chunk.toString());
      if (typeof response === "string") socket.end(response); else response(socket);
    });
  });
  server.on("tlsClientError", () => {});
  server.on("connection", (socket) => { sockets.push(socket); socket.on("error", () => {}); });
  servers.push(server); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address(); if (!address || typeof address === "string") throw new Error("missing address");
  vi.spyOn(net, "connect").mockImplementation((() => {
    const socket = realConnect({ host: "127.0.0.1", port: address.port }); sockets.push(socket);
    Object.defineProperty(socket, "remoteAddress", { configurable: true, get: () => "93.184.216.34" });
    return socket;
  }) as typeof net.connect);
  const connect = vi.spyOn(tls, "connect").mockImplementation(((options: tls.ConnectionOptions) => {
    const socket = realTlsConnect({ ...options, ...(trust ? { ca: cert } : {}) }); sockets.push(socket);
    Object.defineProperty(socket, "remoteAddress", { configurable: true, get: () => tlsPeer });
    return socket;
  }) as typeof tls.connect);
  return { seen, connect };
}
describe("TLS identity", () => {
  it("preserves original SNI, Host and certificate hostname over the pinned TCP socket", async () => {
    const f = await tlsFixture(); await send(tlsUrl);
    expect(f.seen.sni).toEqual(["api.example.com"]);
    expect(f.seen.requests[0]).toContain("Host: api.example.com\r\n");
    expect(f.connect.mock.calls[0]?.[0]).toMatchObject({ socket: expect.any(net.Socket), servername: "api.example.com", rejectUnauthorized: true, minVersion: "TLSv1.2", ALPNProtocols: ["http/1.1"] });
    expect(f.connect.mock.calls[0]?.[0]).not.toHaveProperty("host");
    expect(f.connect.mock.calls[0]?.[0]).not.toHaveProperty("ca");
  });
  it("rejects an untrusted certificate without sending HTTP", async () => {
    const f = await tlsFixture(false); await rejected(send(tlsUrl), "HTTP_TLS_FAILED");
    expect(f.seen.requests).toHaveLength(0);
  });
  it("rejects a trusted certificate for the wrong hostname without HTTP", async () => {
    const f = await tlsFixture(); await rejected(send("https://other.example.com/health"), "HTTP_TLS_FAILED");
    expect(f.seen.requests).toHaveLength(0);
  });
  it("verifies TCP peer before beginning TLS", async () => {
    await fixture("", "8.8.8.8"); const connect = vi.spyOn(tls, "connect");
    await rejected(send(tlsUrl), "HTTP_PEER_MISMATCH"); expect(connect).not.toHaveBeenCalled();
  });
});

describe("deadlines, cancellation and cleanup", () => {
  it("destroys a stalled TCP attempt after three seconds with no fallback", async () => {
    vi.useFakeTimers();
    const socket = new net.Socket(); sockets.push(socket);
    const connect = vi.spyOn(net, "connect").mockReturnValue(socket);
    const pending = rejected(send(), "HTTP_CONNECT_TIMEOUT");
    await vi.advanceTimersByTimeAsync(3000); await pending;
    expect(socket.destroyed).toBe(true); expect(connect).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("bounds stalled DNS and cancels it", async () => {
    vi.useFakeTimers(); resolve4.mockImplementation(() => new Promise(() => {}));
    const connect = vi.spyOn(net, "connect");
    const pending = rejected(send(), "HTTP_DNS_TIMEOUT");
    await vi.advanceTimersByTimeAsync(2000); await pending;
    expect(cancel).toHaveBeenCalledTimes(1); expect(connect).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });
  it("aborts DNS without raw external abort reason", async () => {
    resolve4.mockImplementation(() => new Promise(() => {}));
    const controller = new AbortController(); const pending = rejected(send(url, controller.signal), "HTTP_ABORTED");
    await new Promise<void>((resolve) => setImmediate(resolve)); controller.abort("SECRET"); await pending;
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it("aborts a pending TCP connection and removes the external listener", async () => {
    const socket = new net.Socket(); sockets.push(socket); vi.spyOn(net, "connect").mockReturnValue(socket);
    const controller = new AbortController(); const remove = vi.spyOn(controller.signal, "removeEventListener");
    const pending = rejected(send(url, controller.signal), "HTTP_ABORTED");
    await new Promise<void>((resolve) => setImmediate(resolve)); controller.abort(); await pending;
    expect(socket.destroyed).toBe(true); expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });
  it.each(["headers", "body"])("actively destroys an idle %s response", async (phase) => {
    const f = await fixture((socket) => { if (phase === "body") socket.write("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nx"); });
    await rejected(send(), "HTTP_IDLE_TIMEOUT");
    expect(f.connect.mock.results[0]?.value.destroyed).toBe(true);
  });
  it("bounds stalled TLS within the same three-second connection budget", async () => {
    const f = await fixture(() => {}); // TCP accepts, never answers the TLS handshake.
    await rejected(send(tlsUrl), "HTTP_CONNECT_TIMEOUT");
    expect(f.connect.mock.results[0]?.value.destroyed).toBe(true);
  });
  it("total deadline wins over a continuously active response and cleans up", async () => {
    let interval: ReturnType<typeof setInterval> | undefined;
    const f = await fixture((socket) => {
      socket.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n");
      interval = setInterval(() => socket.write("1\r\nx\r\n"), 100);
    });
    try {
      await rejected(send(), "HTTP_DEADLINE_EXCEEDED");
      expect(f.connect.mock.results[0]?.value.destroyed).toBe(true);
    } finally { clearInterval(interval); }
  });
  it("cancels an active body and destroys the socket", async () => {
    const controller = new AbortController();
    const f = await fixture((socket) => { socket.write("HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\nx"); controller.abort(); });
    await rejected(send(url, controller.signal), "HTTP_ABORTED");
    expect(f.connect.mock.results[0]?.value.destroyed).toBe(true);
  });
  it("destroys the socket on success and on parser rejection", async () => {
    const f = await fixture("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"); await send();
    expect(f.connect.mock.results[0]?.value.destroyed).toBe(true);
    f.connect.mockRestore();
    const bad = await fixture("HTTP/1.1 200 OK\r\nINVALID HEADER\r\n\r\n"); await rejected(send(), "HTTP_RESPONSE_INVALID");
    expect(bad.connect.mock.results[0]?.value.destroyed).toBe(true);
  });
});

describe("additional fail-closed boundaries", () => {
  it.each([
    { agent: {} }, { lookup: () => {} }, { ca: "SECRET" }, { rejectUnauthorized: false },
    { redirect: "follow" }, { socketPath: "/tmp/socket" }, { host: "localhost" },
    { method: "POST" }, { headers: [{ key: "Authorization", value: "SECRET" }] }, { body: "SECRET" },
  ])("rejects unstripped transport options %# without network", async (patch) => {
    const connect = vi.spyOn(net, "connect");
    await rejected(createSecureHttpTransport({ allowedTargets: [url] })({ ...request, ...patch }), "HTTP_REQUEST_UNSUPPORTED");
    expect(resolve4).not.toHaveBeenCalled(); expect(connect).not.toHaveBeenCalled();
  });
  it("is default-deny and supports deployment self-target denies", async () => {
    const connect = vi.spyOn(net, "connect");
    await rejected(createSecureHttpTransport()(request), "HTTP_TARGET_NOT_ALLOWED");
    await rejected(createSecureHttpTransport({ allowedTargets: [url], blockedCidrs: ["93.184.216.0/24"] })(request), "HTTP_DNS_INVALID");
    expect(connect).not.toHaveBeenCalled();
  });
  it("rejects a payload exceeding its declared Content-Length", async () => {
    await fixture("HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\n" + "x".repeat(65537));
    await rejected(send(), "HTTP_RESPONSE_INVALID");
  });
  it("rejects oversized interim headers before final metadata", async () => {
    await fixture("HTTP/1.1 103 Early Hints\r\nX-Large: " + "x".repeat(16385) + "\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
    await rejected(send(), "HTTP_HEADERS_TOO_LARGE");
  });
  it("accepts exactly 32 response fields without truncation", async () => {
    await fixture("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n" + Array.from({ length: 31 }, (_, i) => `X-${i}: value\r\n`).join("") + "\r\n");
    expect((await send()).statusCode).toBe(200);
  });
  it("rechecks TLS peer identity before releasing HTTP bytes", async () => {
    const f = await tlsFixture(true, "8.8.8.8");
    await rejected(send(tlsUrl), "HTTP_PEER_MISMATCH"); expect(f.seen.requests).toHaveLength(0);
  });
});

describe("late cancellation boundaries", () => {
  it("does not release HTTP bytes if the total budget expired while the event loop was paused", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const f = await fixture("");
    const connect = f.connect.getMockImplementation()!;
    f.connect.mockImplementation(((options: net.NetConnectOpts) => {
      const socket = (connect as unknown as (options: net.NetConnectOpts) => net.Socket)(options);
      socket.prependOnceListener("connect", () => { now = 10_001; });
      return socket;
    }) as typeof net.connect);
    await rejected(send(), "HTTP_DEADLINE_EXCEEDED");
    expect(f.requests).toHaveLength(0);
    expect(f.connect.mock.results[0]?.value.destroyed).toBe(true);
  });
  it("cancels during TLS handshake and destroys both sockets", async () => {
    const f = await fixture(() => {});
    const controller = new AbortController();
    const connect = vi.spyOn(tls, "connect").mockImplementation(((options: tls.ConnectionOptions) => {
      const socket = realTlsConnect(options); sockets.push(socket);
      setImmediate(() => controller.abort("SECRET"));
      return socket;
    }) as typeof tls.connect);
    await rejected(send(tlsUrl, controller.signal), "HTTP_ABORTED");
    expect(connect.mock.results[0]?.value.destroyed).toBe(true);
    expect(f.connect.mock.results[0]?.value.destroyed).toBe(true);
  });
});

it("rechecks the deadline immediately before releasing queued request headers", async () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const f = await fixture("");
  const request = http.request;
  vi.spyOn(http, "request").mockImplementation(((...args: Parameters<typeof http.request>) => {
    const result = Reflect.apply(request, http, args) as http.ClientRequest;
    now = 10_001; // The process was paused after socket handoff, before end().
    return result;
  }) as typeof http.request);
  await rejected(send(), "HTTP_DEADLINE_EXCEEDED");
  expect(f.requests).toHaveLength(0);
});

const HEADER_BYTES = 16 * 1024;
const finalHead = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n";
function paddedHead(bytes: number, status = "200 OK", length = 0, padding = " ") {
  const prefix = `HTTP/1.1 ${status}\r\nX-Padding: `;
  const suffix = `\r\nContent-Length: ${length}\r\n\r\n`;
  return prefix + padding.repeat(bytes - Buffer.byteLength(prefix + suffix)) + suffix;
}
async function headerFixture(secure: boolean, wire: string | ((socket: net.Socket) => void)) {
  if (secure) {
    const f = await tlsFixture(true, "93.184.216.34", wire);
    return { run: () => send(tlsUrl), client: () => f.connect.mock.results[0]?.value as net.Socket };
  }
  const f = await fixture(wire);
  return { run: () => send(), client: () => f.connect.mock.results[0]?.value as net.Socket };
}
describe.each([false, true])("aggregate wire header budget secure=%s", (secure) => {
  it.each(["final", "interim", "aggregate"])("rejects oversized %s whitespace headers and destroys the socket", async (phase) => {
    const head = phase === "aggregate"
      ? paddedHead(8200, "103 Early Hints") + paddedHead(8200)
      : phase === "interim" ? paddedHead(1024 * 1024, "103 Early Hints") + finalHead : paddedHead(1024 * 1024);
    const f = await headerFixture(secure, head);
    const error = await f.run().catch((error: unknown) => error);
    expect(error).toMatchObject({ code: "HTTP_HEADERS_TOO_LARGE" });
    expect(error).not.toHaveProperty("cause"); expect(String(error)).not.toContain("X-Padding");
    expect(f.client().destroyed).toBe(true);
  });
  it.each([" ", "x"])("accepts the exact wire limit with padding %j and excludes coalesced body bytes", async (padding) => {
    const body = "x".repeat(65536);
    const f = await headerFixture(secure, paddedHead(HEADER_BYTES, "200 OK", body.length, padding) + body);
    expect((await f.run()).bytesReceived).toBe(body.length);
    expect(f.client().destroyed).toBe(true);
  });
  it("counts informational status lines and CRLF toward the same exact budget", async () => {
    const interim = "HTTP/1.1 103 Early Hints\r\n\r\n";
    const f = await headerFixture(secure, interim + paddedHead(HEADER_BYTES - Buffer.byteLength(interim)));
    expect((await f.run()).statusCode).toBe(200);
  });
  it("rejects exactly one byte beyond the aggregate limit", async () => {
    const interim = "HTTP/1.1 103 Early Hints\r\n\r\n";
    const f = await headerFixture(secure, interim + paddedHead(HEADER_BYTES - Buffer.byteLength(interim) + 1));
    await rejected(f.run(), "HTTP_HEADERS_TOO_LARGE"); expect(f.client().destroyed).toBe(true);
  });
  it("aborts an unterminated whitespace flood before waiting for response completion", async () => {
    const f = await headerFixture(secure, (socket) => socket.write("HTTP/1.1 200 OK\r\nX: " + " ".repeat(HEADER_BYTES)));
    await rejected(f.run(), "HTTP_HEADERS_TOO_LARGE"); expect(f.client().destroyed).toBe(true);
  });
  it("rejects bare-LF framing rather than losing header/body synchronization", async () => {
    const f = await headerFixture(secure, "HTTP/1.1 200 OK\nContent-Length: 0\n\n");
    await rejected(f.run(), "HTTP_RESPONSE_INVALID");
  });
  it.each([0, 1])("handles fragmented interim/final CRLF delimiters with %i extra header bytes", async (extra) => {
    const interim = "HTTP/1.1 103 Early Hints\r\n\r\n";
    const head = paddedHead(HEADER_BYTES - Buffer.byteLength(interim) + extra, "200 OK", 4);
    const wire = interim + head + "BODY";
    const cuts = [1, 8, interim.length - 3, interim.length - 1, interim.length + 1, wire.length - 7, wire.length - 5, wire.length - 3, wire.length];
    const f = await headerFixture(secure, (socket) => {
      socket.setNoDelay(true);
      let start = 0;
      const write = () => {
        const end = cuts.shift(); if (end === undefined || socket.destroyed) return;
        socket.write(wire.slice(start, end)); start = end;
        if (cuts.length) setImmediate(write); else socket.end();
      };
      write();
    });
    if (extra) await rejected(f.run(), "HTTP_HEADERS_TOO_LARGE");
    else expect((await f.run()).bytesReceived).toBe(4);
    expect(f.client().destroyed).toBe(true);
  });
});

describe("vault credential injection (Phase 6B)", () => {
  const SECRET = "tok_fixture_4c1d9e";
  const sendWith = (credential: HttpCredentialHeader) =>
    createSecureHttpTransport({ allowedTargets: [url] })(request, undefined, credential);

  it("writes the credential header only on the verified socket and returns metadata only", async () => {
    const f = await fixture("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
    const result = await sendWith(new HttpCredentialHeader("Authorization", `Bearer ${SECRET}`));
    expect(f.requests[0]).toContain(`Authorization: Bearer ${SECRET}\r\n`);
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(Object.keys(result).sort()).toEqual(["bytesReceived", "durationMs", "ok", "statusCode"]);
  });

  it.each([["Host", "evil.example"], ["accept-encoding", "gzip"], ["X-Key", "a\r\nX-Injected: 1"], ["Bad Name", "v"]])(
    "refuses fixed-header overrides and injection (%s) before any request bytes",
    async (name, value) => {
      const f = await fixture("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
      const outcome = sendWith(new HttpCredentialHeader(name, value));
      await rejected(outcome, "HTTP_REQUEST_UNSUPPORTED");
      expect(f.requests).toEqual([]);
    },
  );

  it("keeps transport failures free of credential material", async () => {
    await fixture((socket) => socket.end("HTTP/1.1 302 Found\r\nLocation: https://x.example/\r\nContent-Length: 0\r\n\r\n"));
    const error = await sendWith(new HttpCredentialHeader("X-API-Key", SECRET)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(JSON.stringify(error)).not.toContain(SECRET);
    expect(String((error as Error).message)).not.toContain(SECRET);
    expect(String((error as Error).stack)).not.toContain(SECRET);
  });
});
