import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Phase 6 packaging: liveness/readiness probes. Container healthchecks and
 * load balancers address the container directly (any Host, no session, no
 * trusted-ingress client IP), so the probes must pass the host pin and the
 * session gate while every other path keeps both.
 */
const readiness = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock("next/server", async () => ({
  ...(await vi.importActual<typeof import("next/server")>("next/server.js")),
  connection: async () => undefined,
}));
vi.mock("@/lib/server/readiness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/readiness")>()),
  checkReadiness: readiness.check,
}));

import { GET as health } from "@/app/api/health/route";
import { GET as ready } from "@/app/api/ready/route";
import { proxy } from "@/proxy";

const { checkReadiness } = await vi.importActual<typeof import("@/lib/server/readiness")>(
  "@/lib/server/readiness",
);

afterEach(() => {
  vi.unstubAllEnvs();
  readiness.check.mockReset();
});

describe("checkReadiness", () => {
  it("is ready only when both dependencies answer", async () => {
    const ok = () => Promise.resolve();
    expect(await checkReadiness({ database: ok, redis: ok })).toEqual({
      ready: true,
      checks: { database: "ok", redis: "ok" },
    });
    expect(
      await checkReadiness({ database: () => Promise.reject(new Error("refused: secret detail")), redis: ok }),
    ).toEqual({ ready: false, checks: { database: "fail", redis: "ok" } });
  });

  it("fails a dependency that hangs past the timeout", async () => {
    const result = await checkReadiness({
      database: () => Promise.resolve(),
      redis: () => new Promise(() => undefined),
      timeoutMs: 20,
    });
    expect(result).toEqual({ ready: false, checks: { database: "ok", redis: "fail" } });
  });
});

describe("probe routes", () => {
  it("liveness answers without touching dependencies", async () => {
    const response = await health();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "ok" });
    expect(readiness.check).not.toHaveBeenCalled();
  });

  it("readiness returns 200 when ready and 503 with check states otherwise", async () => {
    readiness.check.mockResolvedValueOnce({ ready: true, checks: { database: "ok", redis: "ok" } });
    expect((await ready()).status).toBe(200);

    readiness.check.mockResolvedValueOnce({ ready: false, checks: { database: "fail", redis: "ok" } });
    const down = await ready();
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ status: "unavailable", checks: { database: "fail", redis: "ok" } });
  });
});

describe("proxy probe bypass", () => {
  const run = (method: string, path: string, host: string) =>
    proxy(new NextRequest(`http://${host}${path}`, { method, headers: { host } }));

  it.each(["/api/health", "/api/ready"])("lets GET/HEAD %s through on any host without a session", async (path) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_URL", "https://app.example.com");
    for (const method of ["GET", "HEAD"]) {
      const response = await run(method, path, "10.0.0.5:3000");
      expect(response.headers.get("x-middleware-next")).toBe("1");
    }
  });

  it.each([
    ["POST", "/api/health"],
    ["GET", "/api/health/extra"],
    ["GET", "/api/readyz"],
    ["GET", "/login"],
  ])("keeps the host pin for %s %s", async (method, path) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("AUTH_URL", "https://app.example.com");
    expect((await run(method, path, "10.0.0.5:3000")).status).toBe(421);
  });
});
