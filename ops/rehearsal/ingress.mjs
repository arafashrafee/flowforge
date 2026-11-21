import { existsSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Permit only the fixture setup endpoints before cutover. Default-deny POSTs
// so alternate spellings, encodings and router normalization cannot open admission.
const fixturePosts = new Set(["/api/auth/register", "/api/auth/callback/credentials", "/api/workflows"]);
const publication = /^\/api\/workflows\/[a-f0-9-]{36}\/publish$/;
const publicHeaders = [
  "accept", "accept-language", "content-type", "content-length", "cookie", "origin",
  "referer", "user-agent", "idempotency-key", "execution-retry-until",
  "rsc", "next-router-state-tree", "next-router-prefetch", "next-url",
];

export function createIngress(canonical, control, upstreamHost, upstreamPort) {
  const gateFile = join(control, "active", "admission-open");
  return createServer((incoming, outgoing) => {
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
        !existsSync(gateFile)) {
      outgoing.writeHead(503, { "content-type": "application/json" }).end('{"error":"Rehearsal ingress gate closed."}');
      return;
    }

    const headers = { host: canonical.host, "x-flowforge-client-ip": incoming.socket.remoteAddress };
    for (const name of publicHeaders) {
      if (incoming.headers[name] !== undefined) headers[name] = incoming.headers[name];
    }
    const upstream = request({
      hostname: upstreamHost, port: upstreamPort, path: path + target.search, method: incoming.method, headers,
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
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createIngress(new URL(process.env.AUTH_URL), "/rehearsal/control", "web", 3000).listen(3080, "0.0.0.0");
}
