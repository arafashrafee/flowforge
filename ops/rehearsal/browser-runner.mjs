import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { connect, createServer } from "node:net";
import { chromium } from "playwright-core";

const controlPort = 3700;

if (process.argv[2] === "relay") {
  const connection = connect(controlPort, "127.0.0.1");
  await once(connection, "connect");
  process.stdin.pipe(connection);
  connection.pipe(process.stdout);
  connection.once("close", () => process.stdin.pause());
} else {
  const origin = new URL(process.env.REHEARSAL_ORIGIN);
  assert.equal(origin.protocol, "http:");
  assert.equal(origin.hostname, "127.0.0.1");
  assert.match(origin.port, /^\d+$/);
  assert.notEqual(Number(origin.port), controlPort);
  mkdirSync("/tmp/browser-home", { mode: 0o700, recursive: true });
  const frontend = createServer(client => {
    const ingress = connect(3080, "ingress");
    client.on("error", () => ingress.destroy());
    ingress.on("error", () => client.destroy());
    client.pipe(ingress);
    ingress.pipe(client);
  }).listen(Number(origin.port), "127.0.0.1");
  await once(frontend, "listening");
  const browser = await chromium.launchServer({
    host: "127.0.0.1", port: controlPort, wsPath: "/flowforge",
    args: ["--disable-background-networking"],
  });
  console.log("Isolated Chromium server ready");
  const stop = () => {
    frontend.close();
    void browser.close().catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  browser.once("close", () => {
    frontend.close();
  });
}
