import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath, URL } from "node:url";

import "./bootstrap";

/**
 * Integration suite global setup: boots the Next dev server on port 3100
 * (distinct from any human-run dev server on 3000) and waits for it to
 * answer. First-hit route compilation can take ~10-60s; 5 minutes total
 * covers cold Prisma/argon2 module loads too.
 */

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const PORT = 3100;
const BASE_URL = `http://127.0.0.1:${PORT}`;

const LOG_TAIL_LINES = 40;
const STARTUP_TIMEOUT_MS = 300_000;

let child: ChildProcess | null = null;
let logTail: string[] = [];

function log(line: string): void {
  logTail.push(line);
  if (logTail.length > LOG_TAIL_LINES) logTail.shift();
  if (process.env.VITEST_DEBUG) process.stdout.write(`[web:3100] ${line}\n`);
}

export async function setup(): Promise<void> {
  child = spawn(
    "pnpm",
    ["--filter", "web", "exec", "next", "dev", "--port", String(PORT)],
    {
      cwd: REPO_ROOT,
      // Inherit the loaded env (AUTH_SECRET, DATABASE_URL, REDIS_URL…).
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  child.stdout?.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split(/\r?\n/)) {
      if (line.trim().length > 0) log(line);
    }
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split(/\r?\n/)) {
      if (line.trim().length > 0) log(line);
    }
  });

  const exited = new Promise<void>((resolve) => {
    child?.on("exit", () => resolve());
  });
  void exited;

  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  let lastError: unknown = null;

  while (Date.now() < deadline) {
    // Fail fast if the server process died during startup.
    if (child.exitCode !== null) {
      break;
    }
    try {
      // Generous per-attempt window: the first request compiles routes.
      const res = await fetch(`${BASE_URL}/login`, {
        signal: AbortSignal.timeout(120_000),
      });
      await res.body?.cancel();
      if (res.status < 500) {
        // Proxy redirect (3xx) or a rendered page (2xx) both mean the server
        // is compiled and answering.
        return;
      }
      lastError = new Error(`dev server answered ${res.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  const tail = logTail.join("\n");
  const reason =
    lastError instanceof Error ? `${lastError.name}: ${lastError.message}` : String(lastError);
  throw new Error(
    `Next dev server did not become ready on port ${PORT} within ${STARTUP_TIMEOUT_MS / 1000}s (${reason}).\n--- dev output tail ---\n${tail}`,
  );
}

export async function teardown(): Promise<void> {
  if (!child) return;
  const proc = child;
  child = null;

  const exited = new Promise<void>((resolve) => {
    proc.once("exit", () => resolve());
  });

  proc.kill("SIGTERM");
  const graceful = await Promise.race([
    exited.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), 5_000)),
  ]);
  if (!graceful) {
    proc.kill("SIGKILL");
    await exited;
  }
}
