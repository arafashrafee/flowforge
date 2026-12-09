import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

const originPort = 3110;
const ipv4 = { host: "127.0.0.1", localAddress: "127.0.0.1" };
const ipv6 = { host: "::1", localAddress: "::1" };
const clientIpHeader = "x-flowforge-client-ip";
// Production serves only AUTH_URL's host (421 otherwise), so every request,
// direct or through the test proxy, presents that host.
const canonicalHost = `127.0.0.1:${originPort}`;

function send(port, client, path, payload, attempt = 1, json = path.endsWith("/register")) {
  const body = payload && (json ? JSON.stringify(payload) : new URLSearchParams(payload).toString());
  return new Promise((resolve, reject) => {
    const req = request({
      ...client,
      port,
      path,
      method: body ? "POST" : "GET",
      headers: {
        host: canonicalHost,
        ...(body && {
          "content-type": json ? "application/json" : "application/x-www-form-urlencoded",
        }),
        "x-forwarded-for": `203.0.113.${attempt}, 198.51.100.${attempt}`,
        "x-real-ip": `198.51.100.${attempt}`,
        [clientIpHeader]: `203.0.113.${attempt}`,
      },
    }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.setTimeout(5_000, () => req.destroy(new Error("Auth request timed out")));
    req.on("error", reject);
    req.end(body);
  });
}

async function startApp(t, trustProxy, redisUrl) {
  const redis = new URL(process.env.REDIS_URL);
  redis.pathname = trustProxy ? "/15" : "/14";
  const child = spawn(process.execPath, ["server.mjs"], {
    env: {
      ...process.env,
      REDIS_URL: redisUrl ?? redis.href,
      HOST: "::",
      PORT: String(originPort),
      AUTH_URL: `http://${canonicalHost}`,
      TRUST_PROXY: String(trustProxy),
      TRUSTED_PROXY_IPS: trustProxy ? "127.0.0.1" : "",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const exited = once(child, "exit");
  t.after(async () => {
    child.kill();
    await exited;
  });

  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) break;
    try {
      // In proxy mode this probe supplies the identity header from the
      // allowlisted local peer. The tests below use an actual HTTP proxy.
      assert.equal(await send(originPort, ipv4, "/api/auth/csrf"), 200);
      return;
    } catch {
      await delay(200);
    }
  }
  throw new Error("Production web server did not become ready");
}

async function startProxy(t) {
  const proxy = createServer((incoming, outgoing) => {
    const upstream = request({
      ...ipv4,
      port: originPort,
      method: incoming.method,
      path: incoming.url,
      headers: {
        ...incoming.headers,
        [clientIpHeader]: incoming.socket.remoteAddress,
      },
    }, (response) => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.pipe(outgoing);
    });
    upstream.on("error", () => {
      outgoing.writeHead(502);
      outgoing.end();
    });
    incoming.pipe(upstream);
  });
  proxy.listen(0, "::");
  await once(proxy, "listening");
  t.after(() => new Promise((resolve, reject) => {
    proxy.close((error) => error ? reject(error) : resolve());
  }));
  return proxy.address().port;
}

async function verifyClientIsolation(port, client, otherClient, testId) {
  const register = "/api/auth/register";
  const credentials = "/api/auth/callback/credentials";
  const invalidRegistration = { email: "invalid" };
  for (let attempt = 1; attempt <= 5; attempt++) {
    assert.equal(await send(port, client, register, invalidRegistration, attempt), 400);
  }
  assert.equal(await send(port, client, register, invalidRegistration, 6), 429);
  assert.equal(await send(port, otherClient, register, invalidRegistration, 6), 400);

  // The malformed credentials reach Auth.js without authenticating. Vary
  // emails to exercise the IP limit independently of the per-email limit.
  for (let attempt = 1; attempt <= 10; attempt++) {
    const email = `${testId}-${attempt}@rate-limit.test`;
    const status = await send(port, client, credentials, { email }, attempt);
    assert.ok(status >= 200 && status < 500 && status !== 429, `unexpected auth status: ${status}`);
  }
  const email = `${testId}-blocked@rate-limit.test`;
  assert.equal(await send(port, client, credentials, { email }, 11), 429);
  const status = await send(port, otherClient, credentials, { email }, 11);
  assert.ok(status >= 200 && status < 500 && status !== 429, `unexpected auth status: ${status}`);
}

async function verifyCredentialEncodings(port, client) {
  const path = "/api/auth/callback/credentials";
  const email = "email-budget@rate-limit.test";
  for (let attempt = 1; attempt <= 5; attempt++) {
    assert.equal(await send(port, client, path, { email }, attempt), 302);
  }
  const repeated = [["email", "decoy@rate-limit.test"], ["email", email]];
  assert.deepEqual([
    await send(port, client, path, repeated, 6),
    await send(port, client, path, { email }, 7, true),
  ], [429, 429]);
}

test("production rate limits ignore forged headers and isolate direct clients", async (t) => {
  await startApp(t, false);
  await verifyClientIsolation(originPort, ipv4, ipv6, "direct");
  await verifyCredentialEncodings(originPort, ipv6);
});

test("production rate limits isolate proxied clients and reject direct spoofing", async (t) => {
  await startApp(t, true);
  const port = await startProxy(t);
  assert.equal(await send(originPort, ipv6, "/api/auth/csrf"), 400);
  await verifyClientIsolation(port, ipv4, ipv6, "proxy");
});

test("production authentication rejects requests when its limiter is unavailable", async (t) => {
  await startApp(t, false, "redis://127.0.0.1:1");
  assert.equal(await send(originPort, ipv4, "/api/auth/register", { email: "invalid" }), 503);
  assert.equal(await send(originPort, ipv4, "/api/auth/callback/credentials", { email: "invalid" }), 503);
});
