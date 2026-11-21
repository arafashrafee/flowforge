import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { openBrowserTunnel } from "./browser-tunnel.mjs";

test("host browser relay denies discovery and opens only one authenticated upgrade", async t => {
  let relays = 0;
  const tunnel = await openBrowserTunnel(() => {
    relays++;
    return spawn(process.execPath, ["-e", `
      process.stdin.once("data", data => {
        if (String(data).includes("x-flowforge-rehearsal-token")) process.exit(3);
        process.stdout.write("HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n\\r\\n");
      });
    `], { stdio: ["pipe", "pipe", "ignore"] });
  });
  t.after(() => tunnel.close());
  const endpoint = new URL(tunnel.url);
  async function connect(path, headers = {}) {
    const outgoing = request({ hostname: endpoint.hostname, port: endpoint.port, path, headers });
    const response = once(outgoing, "response").then(([reply]) => {
      reply.resume();
      return reply.statusCode;
    });
    const upgrade = once(outgoing, "upgrade").then(([reply, socket]) => {
      socket.destroy();
      return reply.statusCode;
    });
    outgoing.end();
    return Promise.race([response, upgrade]);
  }
  const websocket = { connection: "upgrade", upgrade: "websocket" };
  assert.equal(await connect("/json"), 404);
  assert.equal(await connect(endpoint.pathname, websocket), 403);
  assert.equal(relays, 0);
  assert.equal(await connect(endpoint.pathname, { ...websocket, ...tunnel.headers }), 101);
  assert.equal(await connect(endpoint.pathname, { ...websocket, ...tunnel.headers }), 403);
  assert.equal(relays, 1);
});

test("an exiting Docker relay disconnects the authorized controller", async t => {
  const tunnel = await openBrowserTunnel(() => spawn(process.execPath, ["-e", `
    process.stdin.once("data", () => {
      process.stdout.write("HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\n\\r\\n",
        () => setTimeout(() => process.exit(42), 150));
    });
  `], { stdio: ["pipe", "pipe", "ignore"] }));
  t.after(() => tunnel.close());
  const endpoint = new URL(tunnel.url);
  const sent = request({
    hostname: endpoint.hostname, port: endpoint.port, path: endpoint.pathname,
    headers: { connection: "upgrade", upgrade: "websocket", ...tunnel.headers },
  });
  const upgrade = once(sent, "upgrade");
  sent.end();
  const [reply, socket] = await upgrade;
  assert.equal(reply.statusCode, 101);
  socket.resume();
  await once(socket, "close");
});
