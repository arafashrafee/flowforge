import { pino, type pino as P } from "pino";

/**
 * Structured JSON logger for the worker.
 * Pretty-printed in development via pino-pretty; raw JSON in production logs.
 */
export type Logger = P.Logger;

export function safeErrorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

export function createLogger(level: string = (process.env.LOG_LEVEL ?? "info")): Logger {
  const service = process.env.LOG_SERVICE_NAME ?? "@flowforge/worker";

  const logger = pino(
    {
      level,
      base: { service }, // included in every log line
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    process.env.NODE_ENV === "development"
      ? pino.transport({
          target: "pino-pretty",
          options: { singleLine: true, ignore: "pid,hostname,service" },
        })
      : undefined,
  );

  return logger;
}
