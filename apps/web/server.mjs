import { createServer } from "node:http";

import { createClientIpResolver, runWithClientIp } from "./src/lib/server/client-ip.mjs";

const dev = process.argv.includes("--dev");
process.env.NODE_ENV = dev ? "development" : "production";
const { default: next } = await import("next");

const hostname = process.env.HOST;
const port = Number(process.env.PORT ?? 3000);
const server = createServer();
const app = next({ dev, hostname, port, httpServer: server, turbopack: dev });
const handle = app.getRequestHandler();

await app.prepare();
const resolveClientIp = createClientIpResolver(process.env);

server.on("request", (request, response) => {
  const ip = resolveClientIp(request.socket.remoteAddress, request.headers);
  if (!ip) {
    response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
    response.end("Client address unavailable.");
    return;
  }

  runWithClientIp(ip, () => handle(request, response)).catch((error) => {
    console.error("Next request failed:", error);
    if (response.headersSent) {
      response.destroy();
      return;
    }
    response.writeHead(500);
    response.end();
  });
});

server.listen(port, hostname, () => {
  console.log(`FlowForge listening on port ${port}`);
});
