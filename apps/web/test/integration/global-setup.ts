import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { PrismaClient } from "@flowforge/db";

import "./bootstrap";
import { ensureTestRuntimeRole } from "./runtime-role";

import {
  ROOT,
  TEST_DB_NAME,
  adminDatabaseUrl,
  testDatabaseUrl,
  testDatabaseOwnerUrl,
} from "./database";

/**
 * Integration suite global setup.
 *
 * 1. Provisions the ISOLATED test database (`flowforge_test`) using the configured
 *    PostgreSQL connection (idempotent). The development database
 *    (`flowforge`) is never migrated, written to, or reset here.
 * 2. Applies Prisma migrations to the test database only
 *    (`prisma migrate deploy` with DATABASE_URL pointed at the test one).
 * 3. Boots the Next dev server on port 3100 with DATABASE_URL overridden to
 *    the test database, and waits for it to answer.
 *
 * First-hit route compilation can take ~10-60s; the overall budget of five
 * minutes covers cold Prisma/argon2 module loads too.
 */

const PORT = 3100;
const BASE_URL = `http://127.0.0.1:${PORT}`;

const LOG_TAIL_LINES = 40;
const STARTUP_TIMEOUT_MS = 300_000;

let child: ChildProcess | null = null;
const logTail: string[] = [];

function log(line: string): void {
  logTail.push(line);
  if (logTail.length > LOG_TAIL_LINES) logTail.shift();
  if (process.env.VITEST_DEBUG) process.stdout.write(`[web:3100] ${line}\n`);
}

/** Creates only the isolated test database, without depending on Docker or psql. */
export async function ensureTestDatabase(): Promise<void> {
  const admin = new PrismaClient({ datasources: { db: { url: adminDatabaseUrl() } } });
  try {
    const existing = await admin.$queryRaw<{ datname: string }[]>`
      SELECT datname FROM pg_database WHERE datname = ${TEST_DB_NAME}
    `;
    if (existing.length > 0) return;

    // Fixed identifier, never derived from user input. CREATE DATABASE cannot
    // run inside a transaction or use a parameter for its identifier.
    await admin.$executeRawUnsafe('CREATE DATABASE "flowforge_test"');
    log(`test database ${TEST_DB_NAME} created`);
  } catch {
    // Driver errors may include connection details; keep credentials out of logs.
    throw new Error("Could not provision flowforge_test. Check the configured PostgreSQL owner connection and CREATEDB permission.");
  } finally {
    await admin.$disconnect();
  }
}

/** `prisma migrate deploy` strictly against the test database. */
function applyTestMigrations(): void {
  const testUrl = testDatabaseOwnerUrl();
  const result = spawnSync(
    "pnpm",
    [
      "--filter",
      "@flowforge/db",
      "exec",
      "prisma",
      "migrate",
      "deploy",
      "--schema",
      "prisma/schema.prisma",
    ],
    {
      cwd: `${ROOT}/packages/db`,
      // Schema reads env("DATABASE_URL") — overridden for this child only.
      env: { ...process.env, DATABASE_URL: testUrl },
      encoding: "utf8",
    },
  );
  if (result.error) {
    throw new Error(`Could not run prisma migrate deploy: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`prisma migrate deploy failed:\n${result.stdout}\n${result.stderr}`);
  }
  log("test database migrations applied");
}

export async function setup(): Promise<void> {
  await ensureTestDatabase();
  applyTestMigrations();
  await ensureTestRuntimeRole();

  child = spawn(
    process.execPath,
    ["server.mjs", "--dev"],
    {
      cwd: `${ROOT}/apps/web`,
      env: {
        ...process.env,
        AUTH_URL: BASE_URL,
        HOST: "127.0.0.1",
        PORT: String(PORT),
        TRUST_PROXY: "false",
        DATABASE_URL: testDatabaseUrl(),
        // Isolated artifacts + dev lock so a human's dev server (own
        // <distDir>/lock) keeps running untouched. See next.config.ts.
        NEXT_TEST_DIST_DIR: ".next-test",
      },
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

  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  let lastError: unknown = null;

  while (Date.now() < deadline) {
    // Fail fast if the server process died during startup.
    if (child.exitCode !== null) break;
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
