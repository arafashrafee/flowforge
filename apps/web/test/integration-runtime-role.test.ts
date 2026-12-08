// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ client: vi.fn(), query: vi.fn(), execute: vi.fn(), login: vi.fn(), disconnect: vi.fn() }));
vi.mock("@flowforge/db", () => ({ PrismaClient: mocks.client }));
import { ensureTestRuntimeRole } from "./integration/runtime-role";

const restrictedRole = { rolcanlogin: true, rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false, member: false };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("GITHUB_ACTIONS", "true");
  vi.stubEnv("DATABASE_URL", "postgresql://app:fixture@localhost:5432/flowforge");
  vi.stubEnv("DATABASE_OWNER_URL", "postgresql://owner:fixture@localhost:5432/flowforge");
  mocks.client.mockImplementationOnce(() => ({ $queryRaw: mocks.query, $executeRawUnsafe: mocks.execute, $disconnect: mocks.disconnect }))
    .mockImplementationOnce(() => ({ $queryRaw: mocks.login, $disconnect: mocks.disconnect }));
  mocks.query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ tablename: "User" }]);
  mocks.login.mockResolvedValue([{ name: "flowforge_test", role: "app" }]);
  mocks.execute.mockResolvedValue(0);
});
afterEach(() => vi.unstubAllEnvs());

describe("CI runtime database role", () => {
  it("never changes local roles", async () => {
    vi.stubEnv("GITHUB_ACTIONS", undefined);
    await ensureTestRuntimeRole();
    expect(mocks.client).not.toHaveBeenCalled();
  });

  it("creates a restricted login and grants only test database application access", async () => {
    await ensureTestRuntimeRole();
    const statements = mocks.execute.mock.calls.map(([sql]) => sql as string);
    expect(statements[0]).toMatch(/^CREATE ROLE "app" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD /);
    expect(statements).toContain('GRANT CONNECT ON DATABASE "flowforge_test" TO "app"');
    expect(statements).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."User" TO "app"');
    expect(statements.some(sql => sql.includes('ON DATABASE "flowforge"'))).toBe(false);
    expect(statements.some(sql => sql.includes("ALL PRIVILEGES"))).toBe(false);
    expect(mocks.login).toHaveBeenCalledOnce();
    expect(mocks.disconnect).toHaveBeenCalledTimes(2);
  });

  it("grants Credential rotation columns only, never identity, tenant or type updates", async () => {
    mocks.query.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([{ tablename: "Credential" }]);
    await ensureTestRuntimeRole();
    const statements = mocks.execute.mock.calls.map(([sql]) => sql as string);
    expect(statements).toContain('REVOKE ALL ON TABLE public."Credential" FROM "app"');
    expect(statements).toContain('GRANT SELECT, INSERT, DELETE, UPDATE ("keyVersion", "wrappedKey", "ciphertext", "updatedAt", "rotatedAt") ON TABLE public."Credential" TO "app"');
    expect(statements.some((sql) => /UPDATE, DELETE ON TABLE public\."Credential"/.test(sql))).toBe(false);
  });

  it("reuses an existing restricted role without changing its password", async () => {
    mocks.query.mockReset().mockResolvedValueOnce([restrictedRole]).mockResolvedValueOnce([]);
    await ensureTestRuntimeRole();
    expect(mocks.execute.mock.calls.some(([sql]) => /CREATE ROLE|ALTER ROLE/.test(sql))).toBe(false);
    expect(mocks.login).toHaveBeenCalledOnce();
  });

  it.each(["rolsuper", "member"])("rejects privileged existing roles (%s)", async (flag) => {
    mocks.query.mockReset().mockResolvedValueOnce([{ ...restrictedRole, [flag]: true }]);
    await expect(ensureTestRuntimeRole()).rejects.toThrow("CI runtime role provisioning or login verification failed");
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it.each(["postgresql://app:fixture@remote.example/flowforge", "postgresql://owner:fixture@localhost:5432/flowforge"])("rejects mismatched endpoints or owner runtime credentials", async (url) => {
    vi.stubEnv("DATABASE_URL", url);
    await expect(ensureTestRuntimeRole()).rejects.toThrow("separate runtime and owner roles");
    expect(mocks.client).not.toHaveBeenCalled();
  });

  it("hides driver errors and verifies runtime login instead of assuming grants work", async () => {
    mocks.login.mockRejectedValue(new Error("sensitive driver details"));
    await expect(ensureTestRuntimeRole()).rejects.toThrow(/^CI runtime role provisioning or login verification failed\. Check the separate test service credentials and grants\.$/);
    expect(mocks.disconnect).toHaveBeenCalledTimes(2);
  });
});
