import { z } from "zod";

/**
 * Environment contract for the background worker (apps/worker).
 *
 * The execution worker persists run state and reads immutable published
 * snapshots, so both Redis and PostgreSQL connections are required.
 */
export const workerEnvSchema = z.object({
  REDIS_URL: z.string().url(),
  DATABASE_URL: z.string().url(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** Parallel job slots per worker process. */
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(5),
  LOG_LEVEL: z
    .enum(["trace", "debug", "info", "warn", "error", "fatal"])
    .default("info"),
});

export type WorkerEnv = z.infer<typeof workerEnvSchema>;

export function validateWorkerEnv(env: unknown): WorkerEnv {
  const result = workerEnvSchema.safeParse(env);
  if (!result.success) {
    console.error(
      "❌ Invalid worker environment variables:",
      result.error.format(),
    );
    throw new Error("Invalid worker environment variables");
  }
  return result.data;
}
