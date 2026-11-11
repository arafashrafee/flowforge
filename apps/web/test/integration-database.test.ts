// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn(), disconnect: vi.fn(), client: vi.fn() }));
vi.mock("@flowforge/db", () => ({
  PrismaClient: mocks.client.mockImplementation(() => ({
    $queryRaw: mocks.query,
    $executeRawUnsafe: mocks.execute,
    $disconnect: mocks.disconnect,
  })),
}));

import { adminDatabaseUrl, testDatabaseOwnerUrl, testDatabaseUrl } from "./integration/database";
import { ensureTestDatabase } from "./integration/global-setup";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("DATABASE_URL", "postgresql://app:app-test@localhost:5433/flowforge?schema=public");
  vi.stubEnv("DATABASE_OWNER_URL", "postgresql://owner:owner-test@localhost:5433/flowforge?schema=public");
  mocks.query.mockResolvedValue([]);
  mocks.execute.mockResolvedValue(1);
  mocks.disconnect.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe("isolated database provisioning", () => {
  it("keeps runtime and owner connections separate while targeting only the test database", () => {
    const runtime = new URL(testDatabaseUrl());
    const owner = new URL(testDatabaseOwnerUrl());
    expect(runtime.pathname).toBe("/flowforge_test");
    expect(owner.pathname).toBe("/flowforge_test");
    expect(runtime.username).toBe("app");
    expect(owner.username).toBe("owner");
    expect(runtime.port).toBe("5433");
    expect(owner.port).toBe("5433");
    expect(new URL(process.env.DATABASE_URL!).pathname).toBe("/flowforge");
    expect(new URL(adminDatabaseUrl()).pathname).toBe("/postgres");
  });

  it("falls back to the configured connection when no owner URL is supplied", () => {
    vi.stubEnv("DATABASE_OWNER_URL", undefined);
    expect(new URL(adminDatabaseUrl()).username).toBe("app");
    expect(testDatabaseOwnerUrl()).toBe(testDatabaseUrl());
  });

  it("leaves an existing test database untouched and disconnects", async () => {
    mocks.query.mockResolvedValue([{ datname: "flowforge_test" }]);
    await ensureTestDatabase();
    expect(mocks.client).toHaveBeenCalledWith({ datasources: { db: { url: adminDatabaseUrl() } } });
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.disconnect).toHaveBeenCalledOnce();
  });

  it("creates only the fixed test database when it is absent", async () => {
    await ensureTestDatabase();
    expect(mocks.query.mock.calls[0][1]).toBe("flowforge_test");
    expect(mocks.execute).toHaveBeenCalledOnce();
    expect(mocks.execute).toHaveBeenCalledWith('CREATE DATABASE "flowforge_test"');
    expect(mocks.disconnect).toHaveBeenCalledOnce();
  });

  it("hides driver connection details and disconnects on failure", async () => {
    mocks.query.mockRejectedValue(new Error("sensitive connection details"));
    await expect(ensureTestDatabase()).rejects.toThrow(/^Could not provision flowforge_test\. Check the configured PostgreSQL owner connection and CREATEDB permission\.$/);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.disconnect).toHaveBeenCalledOnce();
  });
});
