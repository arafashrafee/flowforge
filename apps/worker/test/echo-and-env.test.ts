import { describe, it, expect } from "vitest";
import { validateWorkerEnv } from "@flowforge/validation";
import { echoJobPayloadSchema } from "../src/jobs.js";
import { resolveProcessor } from "../src/processors/index.js";

describe("worker env validation", () => {
  it("applies concurrency and log level defaults", () => {
    const env = validateWorkerEnv({ REDIS_URL: "redis://localhost:6379", DATABASE_URL: "postgresql://user:pass@localhost:5432/app" });
    expect(env.WORKER_CONCURRENCY).toBe(5);
    expect(env.LOG_LEVEL).toBe("info");
    expect(env.NODE_ENV).toBe("development");
  });

  it("coerces numeric env strings", () => {
    const env = validateWorkerEnv({
      REDIS_URL: "redis://localhost:6379",
      DATABASE_URL: "postgresql://user:pass@localhost:5432/app",
      WORKER_CONCURRENCY: "10",
    });
    expect(env.WORKER_CONCURRENCY).toBe(10);
  });

  it("rejects a missing REDIS_URL", () => {
    expect(() => validateWorkerEnv({ WORKER_CONCURRENCY: "3" })).toThrow(
      /Invalid worker environment variables/,
    );
  });

  it("requires DATABASE_URL for persisted workflow execution", () => {
    expect(() => validateWorkerEnv({ REDIS_URL: "redis://localhost:6379" })).toThrow(/Invalid worker environment variables/);
  });

  it("rejects non-numeric concurrency", () => {
    expect(() =>
      validateWorkerEnv({ REDIS_URL: "redis://localhost:6379", WORKER_CONCURRENCY: "five" }),
    ).toThrow(/Invalid worker environment variables/);
  });
});

describe("echo job payload schema", () => {
  it("accepts a valid payload", () => {
    const parsed = echoJobPayloadSchema.parse({ message: "hello", delayMs: 250 });
    expect(parsed.delayMs).toBe(250);
  });

  it("rejects empty messages", () => {
    expect(() => echoJobPayloadSchema.parse({ message: "" })).toThrow();
  });

  it("rejects oversized delays", () => {
    expect(() => echoJobPayloadSchema.parse({ message: "hello", delayMs: 60_000 })).toThrow();
  });
});

describe("processor registry", () => {
  it("resolves the echo processor by job name", () => {
    expect(resolveProcessor("echo")).not.toBeNull();
  });

  it("returns null for unknown job names so the worker fails loudly", () => {
    expect(resolveProcessor("mystery-job")).toBeNull();
  });
});
