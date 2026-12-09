import { writeFile, rm } from "node:fs/promises";

import { PrismaClient } from "@flowforge/db";
import { z } from "@flowforge/validation";

import { createLogger, safeErrorName } from "../logger.js";
import {
  DEFAULT_HTTP_ADMISSION_RETENTION_DAYS,
  MIN_HTTP_ADMISSION_RETENTION_SECONDS,
  runRetentionPass,
} from "./retention.js";

/**
 * Maintenance process: periodic retention for HttpAdmission and
 * ManualExecutionReceipt (see ./retention.ts).
 *
 * It connects only through MAINTENANCE_DATABASE_URL, the `flowforge_maint`
 * role, which may delete from those two tables and nothing else. It never
 * reads DATABASE_URL, so it cannot fall back to the runtime role.
 *
 *   node --import tsx src/maintenance/main.ts          run every interval
 *   node --import tsx src/maintenance/main.ts --once   one pass, then exit
 */
const DAY_SECONDS = 86_400;
const HEARTBEAT_MS = 30_000;

const maintenanceEnvSchema = z.object({
  MAINTENANCE_DATABASE_URL: z.string().url(),
  RETENTION_INTERVAL_SECONDS: z.coerce.number().int().min(60).max(DAY_SECONDS).default(3600),
  HTTP_ADMISSION_RETENTION_DAYS: z.coerce
    .number()
    .min(MIN_HTTP_ADMISSION_RETENTION_SECONDS / DAY_SECONDS)
    .max(3650)
    .default(DEFAULT_HTTP_ADMISSION_RETENTION_DAYS),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal"]).default("info"),
  WORKER_HEALTH_FILE: z.string().optional(),
});

async function main(): Promise<void> {
  const parsed = maintenanceEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    console.error(JSON.stringify({ level: "fatal", msg: `invalid maintenance environment: ${fields}` }));
    process.exit(1);
  }
  const env = parsed.data;
  const logger = createLogger(env.LOG_LEVEL).child({ component: "retention" });
  const db = new PrismaClient({ datasources: { db: { url: env.MAINTENANCE_DATABASE_URL } } });
  const options = { httpAdmissionRetentionSeconds: env.HTTP_ADMISSION_RETENTION_DAYS * DAY_SECONDS };

  const pass = async (): Promise<boolean> => {
    const started = Date.now();
    try {
      const result = await runRetentionPass(db, options);
      logger.info({ ...result, durationMs: Date.now() - started }, "retention pass finished");
      if (!result.complete) logger.warn("retention backlog remains; the next pass continues it");
      return true;
    } catch (error) {
      logger.error({ errorName: safeErrorName(error) }, "retention pass failed");
      return false;
    }
  };

  if (process.argv.includes("--once")) {
    const ok = await pass();
    await db.$disconnect();
    process.exit(ok ? 0 : 1);
  }

  // Heartbeat: the file is rewritten only while the database answers, so the
  // container healthcheck (scripts/healthcheck.mjs) reports a lost database.
  const beat = async () => {
    if (!env.WORKER_HEALTH_FILE) return;
    try {
      await db.$queryRaw`SELECT 1`;
      await writeFile(env.WORKER_HEALTH_FILE, new Date().toISOString());
    } catch (error) {
      logger.error({ errorName: safeErrorName(error) }, "maintenance heartbeat failed");
    }
  };

  let running: Promise<boolean> | null = null;
  const tick = () => {
    if (running) return; // a slow pass is never overlapped
    running = pass().finally(() => {
      running = null;
    });
  };

  logger.info(
    { intervalSeconds: env.RETENTION_INTERVAL_SECONDS, httpAdmissionRetentionDays: env.HTTP_ADMISSION_RETENTION_DAYS },
    "maintenance ready",
  );
  void beat();
  tick();
  const heartbeat = setInterval(() => void beat(), HEARTBEAT_MS);
  const schedule = setInterval(tick, env.RETENTION_INTERVAL_SECONDS * 1000);

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "maintenance stopping");
    clearInterval(heartbeat);
    clearInterval(schedule);
    await running;
    if (env.WORKER_HEALTH_FILE) await rm(env.WORKER_HEALTH_FILE, { force: true }).catch(() => undefined);
    await db.$disconnect();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((error) => {
  console.error(JSON.stringify({ level: "fatal", errorName: safeErrorName(error), msg: "maintenance failed to start" }));
  process.exit(1);
});
