import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

const accessHeader = "x-flowforge-rehearsal-token";
const endpoint = "/flowforge";

export async function openBrowserTunnel(startRelay) {
  const token = randomBytes(32).toString("hex");
  let peer;
  let relay;
  const server = createServer((_request, reply) => reply.writeHead(404).end());
  server.on("upgrade", (request, socket, head) => {
    const supplied = request.headers[accessHeader];
    if (peer || request.method !== "GET" || request.url !== endpoint ||
        typeof supplied !== "string" || Buffer.byteLength(supplied) !== token.length ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", () => socket.destroy());
      return;
    }
    peer = socket;
    relay = startRelay();
    const closeStreams = () => {
      relay.stdin.destroy();
      relay.stdout.destroy();
      peer.destroy();
    };
    peer.on("error", closeStreams);
    peer.on("close", closeStreams);
    relay.on("error", closeStreams);
    relay.on("close", closeStreams);
    relay.stdin.on("error", closeStreams);
    relay.stdout.on("error", closeStreams);
    const headers = request.rawHeaders.flatMap((name, index, raw) =>
      index % 2 === 0 && name.toLowerCase() !== accessHeader ? [name + ": " + raw[index + 1]] : []);
    relay.stdin.write("GET " + endpoint + " HTTP/1.1\r\n" + headers.join("\r\n") + "\r\n\r\n");
    if (head.length) relay.stdin.write(head);
    peer.pipe(relay.stdin);
    relay.stdout.pipe(peer);
    // Deny any additional attempt, even after this authorized connection closes.
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: "ws://127.0.0.1:" + server.address().port + endpoint,
    headers: { [accessHeader]: token },
    close() {
      peer?.destroy();
      server.close();
      server.closeAllConnections();
    },
  };
}
