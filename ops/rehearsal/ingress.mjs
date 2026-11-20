import { existsSync } from "node:fs";
import { createServer, request } from "node:http";

const canonical = new URL(process.env.AUTH_URL);
// Permit only the fixture setup endpoints before cutover. Default-deny POSTs
// so alternate spellings, encodings and router normalization cannot open admission.
const fixturePosts = new Set(["/api/auth/register", "/api/auth/callback/credentials", "/api/workflows"]);
const publication = /^\/api\/workflows\/[a-f0-9-]{36}\/publish$/;
const publicHeaders = [
  "accept", "accept-language", "content-type", "content-length", "cookie", "origin",
  "referer", "user-agent", "idempotency-key", "execution-retry-until",
  "rsc", "next-router-state-tree", "next-router-prefetch", "next-url",
];

createServer((incoming, outgoing) => {
  if (incoming.headers.host !== canonical.host ||
      !incoming.url?.startsWith("/") || incoming.url.startsWith("//")) {
    outgoing.writeHead(400).end();
    return;
  }
  const target = URL.parse(incoming.url, canonical);
  if (!target || target.origin !== canonical.origin || incoming.url !== target.pathname + target.search) {
    outgoing.writeHead(400).end();
    return;
  }
  const path = target.pathname;
  if (incoming.method === "POST" && !fixturePosts.has(path) && !publication.test(path) &&
      !existsSync("/rehearsal/control/admission-open")) {
    outgoing.writeHead(503, { "content-type": "application/json" }).end('{"error":"Rehearsal ingress gate closed."}');
    return;
  }

  const headers = { host: canonical.host, "x-flowforge-client-ip": incoming.socket.remoteAddress };
  for (const name of publicHeaders) {
    if (incoming.headers[name] !== undefined) headers[name] = incoming.headers[name];
  }
  const upstream = request({
    hostname: "web", port: 3000, path: path + target.search, method: incoming.method, headers,
  }, (response) => {
    outgoing.writeHead(response.statusCode, response.headers);
    response.pipe(outgoing);
  });
  upstream.setTimeout(30_000, () => upstream.destroy());
  upstream.on("error", () => {
    if (!outgoing.headersSent) outgoing.writeHead(502).end();
    else outgoing.destroy();
  });
  outgoing.on("close", () => upstream.destroy());
  incoming.pipe(upstream);
}).listen(3080, "0.0.0.0");
