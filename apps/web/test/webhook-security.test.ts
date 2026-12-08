import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Security regressions for the public webhook surface: fail-closed kill
 * switch, cheap rejection before any database work, no workflow enumeration,
 * no caching of responses, no error detail leakage, and a session-bypass in
 * the proxy that covers exactly one method and path shape.
 */
const mocks = vi.hoisted(() => ({
  admit: vi.fn(),
  consume: vi.fn(),
}));
vi.mock("@/lib/server/repositories/workflow-triggers", () => ({ admitWebhookExecution: mocks.admit }));
vi.mock("@/lib/server/rate-limit", () => ({ consumeRateLimit: mocks.consume }));
vi.mock("@/lib/server/client-ip.mjs", () => ({ getRequestClientIp: () => "203.0.113.7" }));

import { POST } from "@/app/api/hooks/workflows/[id]/route";
import { proxy } from "@/proxy";

const TOKEN = `ffwh_${"A".repeat(43)}`;
const workflowId = "0b0c3f2e-9d55-4c55-9d1f-4ab0b3f6f9a1";

function deliver(headers: Record<string, string> = {}, body?: string) {
  const request = new Request(`https://app.example/api/hooks/workflows/${workflowId}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
  return POST(request, { params: Promise.resolve({ id: workflowId }) });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("webhook route security", () => {
  it("fails closed when the kill switch is set, before authentication or admission", async () => {
    vi.stubEnv("WEBHOOK_TRIGGERS_DISABLED", "true");
    const response = await deliver({ authorization: `Bearer ${TOKEN}` }, "{}");
    expect(response.status).toBe(503);
    expect(mocks.consume).not.toHaveBeenCalled();
    expect(mocks.admit).not.toHaveBeenCalled();
  });

  it.each([
    ["no header", {}],
    ["wrong scheme", { authorization: `Basic ${TOKEN}` }],
    ["malformed token", { authorization: "Bearer ffwh_short" }],
    ["token without prefix", { authorization: `Bearer ${"A".repeat(48)}` }],
    ["trailing data", { authorization: `Bearer ${TOKEN} x` }],
  ])("rejects %s with 401 before rate limiting or database work", async (_label, headers) => {
    const response = await deliver(headers, "{}");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(mocks.consume).not.toHaveBeenCalled();
    expect(mocks.admit).not.toHaveBeenCalled();
  });

  it("answers a wrong token exactly like a missing one, so workflows cannot be enumerated", async () => {
    mocks.consume.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mocks.admit.mockResolvedValue({ ok: false, reason: "unauthorized" });
    const wrong = await deliver({ authorization: `Bearer ${TOKEN}` }, "{}");
    const missing = await deliver({}, "{}");
    expect(wrong.status).toBe(missing.status);
    expect(await wrong.json()).toEqual(await missing.json());
  });

  it("rate limits by client IP before reading the body or admitting", async () => {
    mocks.consume.mockResolvedValue({ allowed: false, retryAfterSeconds: 12 });
    const response = await deliver({ authorization: `Bearer ${TOKEN}` }, "{}");
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("12");
    expect(mocks.consume).toHaveBeenCalledWith("webhookIp", "203.0.113.7");
    expect(mocks.admit).not.toHaveBeenCalled();
  });

  it("marks every response no-store and hides internal errors", async () => {
    mocks.consume.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mocks.admit.mockRejectedValue(new Error("connect ECONNREFUSED postgres://owner:secret@db"));
    const response = await deliver({ authorization: `Bearer ${TOKEN}` }, "{}");
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).not.toMatch(/ECONNREFUSED|secret|postgres/);

    mocks.admit.mockResolvedValue({ ok: true, replayed: false, execution: { executionId: workflowId, status: "QUEUED", version: 1 } });
    expect((await deliver({ authorization: `Bearer ${TOKEN}` }, "{}")).headers.get("cache-control")).toBe("no-store");
  });

  it("passes only the validated token, key and flat input to admission", async () => {
    mocks.consume.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mocks.admit.mockResolvedValue({ ok: true, replayed: false, execution: { executionId: workflowId, status: "QUEUED", version: 1 } });
    const response = await deliver(
      { authorization: `Bearer ${TOKEN}`, "idempotency-key": "order-1" },
      JSON.stringify({ orderId: "1" }),
    );
    expect(response.status).toBe(202);
    expect(mocks.admit).toHaveBeenCalledWith({ workflowId, token: TOKEN, idempotencyKey: "order-1", input: { orderId: "1" } });
  });
});

describe("proxy session bypass for webhooks", () => {
  const run = (method: string, path: string) =>
    proxy(new NextRequest(`https://app.example${path}`, { method }));

  it("lets only POST to the exact webhook path through without a session", async () => {
    const allowed = await run("POST", `/api/hooks/workflows/${workflowId}`);
    expect(allowed.headers.get("location")).toBeNull();
    expect(allowed.headers.get("x-middleware-next")).toBe("1");
  });

  it.each([
    ["GET", `/api/hooks/workflows/${workflowId}`],
    ["POST", `/api/hooks/workflows/${workflowId}/extra`],
    ["POST", "/api/hooks/workflows"],
    ["POST", `/api/workflows/${workflowId}/webhook`],
    ["DELETE", `/api/workflows/${workflowId}/webhook`],
  ])("still requires a session for %s %s", async (method, path) => {
    const response = await run(method, path);
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location")!).pathname).toBe("/login");
  });
});
