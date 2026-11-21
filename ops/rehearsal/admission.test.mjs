import assert from "node:assert/strict";
import { mkdtemp, mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { createIngress } from "./ingress.mjs";

test("ingress stays closed when a stale smoke writer retains the old gate directory", async t => {
  const root = await mkdtemp(join(tmpdir(), "ff-ingress-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const control = join(root, "control");
  const active = join(control, "active");
  const stopped = join(control, "shutdown");
  await mkdir(active, { recursive: true });
  // The old harness looked for the flat marker. Leave it present throughout
  // to model a late writer replaying the old open state during teardown.
  await writeFile(join(control, "admission-open"), "");
  await writeFile(join(active, "admission-open"), "");

  let calls = 0;
  const upstream = createServer((request, reply) => {
    calls++;
    request.resume();
    reply.writeHead(202).end();
  }).listen(0, "127.0.0.1");
  t.after(() => upstream.close());
  await once(upstream, "listening");

  const ingress = createIngress(new URL("http://127.0.0.1:32123"), control,
    "127.0.0.1", upstream.address().port).listen(0, "127.0.0.1");
  t.after(() => ingress.close());
  if (!ingress.listening) await once(ingress, "listening");

  const submit = async () => {
    const sent = request({
      hostname: "127.0.0.1", port: ingress.address().port, method: "POST",
      path: "/api/workflows/b930ad21-0c75-493d-8ee2-6d23233397e4/executions",
      headers: { host: "127.0.0.1:32123" },
    });
    const response = once(sent, "response");
    sent.end();
    const [reply] = await response;
    reply.resume();
    await once(reply, "end");
    return reply.statusCode;
  };
  assert.equal(await submit(), 202);
  const pending = await open(join(active, "admission-open"), "w");
  try {
    await rename(active, stopped);
    await pending.writeFile("late write");
    await assert.rejects(writeFile(join(active, "admission-open"), ""), { code: "ENOENT" });
  } finally {
    await pending.close();
  }
  assert.equal(await submit(), 503);
  assert.equal(calls, 1);
});
