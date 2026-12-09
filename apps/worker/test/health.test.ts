import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Redis } from "ioredis";
import { HEALTH_KEY, startHealthReporter } from "../src/health.js";
import type { Logger } from "../src/logger.js";

const run = promisify(execFile);
const healthcheck = fileURLToPath(new URL("../scripts/healthcheck.mjs", import.meta.url));

function silentLogger(): Logger {
  const logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } as unknown as Logger & {
    child: () => Logger;
  };
  (logger as { child: () => Logger }).child = () => logger;
  return logger;
}

async function waitFor(check: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("condition not met");
}

const exists = (path: string) => stat(path).then(() => true, () => false);

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ff-health-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("worker heartbeat file", () => {
  it("writes the file after a successful Redis heartbeat and removes it on stop", async () => {
    const file = join(dir, "heartbeat");
    const redis = { set: vi.fn(async () => "OK"), del: vi.fn(async () => 1) } as unknown as Redis;
    const reporter = startHealthReporter(redis, silentLogger(), { workerId: "w1", pid: 1 }, { healthFile: file });

    await waitFor(() => exists(file));
    expect(redis.set).toHaveBeenCalledWith(HEALTH_KEY, expect.any(String), "EX", expect.any(Number));
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ ok: true, workerId: "w1" });

    await reporter.stop();
    expect(await exists(file)).toBe(false);
  });

  it("does not refresh the file when the Redis heartbeat fails", async () => {
    const file = join(dir, "heartbeat");
    const logger = silentLogger();
    const redis = { set: vi.fn(async () => { throw new Error("down"); }), del: vi.fn() } as unknown as Redis;
    const reporter = startHealthReporter(redis, logger, { workerId: "w1", pid: 1 }, { healthFile: file });

    await waitFor(async () => vi.mocked(logger.error).mock.calls.length > 0);
    expect(await exists(file)).toBe(false);
    await reporter.stop();
  });
});

describe("healthcheck script", () => {
  const check = (file: string | undefined) =>
    run(process.execPath, [healthcheck], { env: { ...process.env, WORKER_HEALTH_FILE: file ?? "" } }).then(
      () => 0,
      (error: { code?: number }) => error.code ?? -1,
    );

  it("passes for a fresh heartbeat", async () => {
    const file = join(dir, "heartbeat");
    await writeFile(file, "{}");
    expect(await check(file)).toBe(0);
  });

  it("fails for a stale, missing or unconfigured heartbeat", async () => {
    const file = join(dir, "heartbeat");
    await writeFile(file, "{}");
    const old = new Date(Date.now() - 120_000);
    await utimes(file, old, old);
    expect(await check(file)).toBe(1);
    expect(await check(join(dir, "missing"))).toBe(1);
    expect(await check(undefined)).toBe(1);
  });
});
