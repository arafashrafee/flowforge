import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  admit: vi.fn(),
  workspaceId: "2f105cef-5785-40bf-888e-d8f2c318612d",
  actorId: "16b13915-d048-4209-8d03-36406aab8cc4",
}));
vi.mock("@/lib/server/authorization", () => ({
  requireApiOrganizationContext: async () => ({ context: { organizationId: mocks.workspaceId, userId: mocks.actorId } }),
  requireApiPermission: async () => null,
}));
vi.mock("@/lib/server/repositories/workflow-executions", () => ({ createQueuedWorkflowExecution: mocks.admit }));
import { POST } from "@/app/api/workflows/[id]/executions/route";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("Manual execution admission configuration", () => {
  it.each([undefined, "https://app.example/wrong-path", "http://app.example"])(
    "fails closed when the canonical origin is absent or invalid (%s)",
    async (config) => {
      vi.stubEnv("AUTH_URL", config);
      const request = new Request("https://app.example/api/workflows/id/executions", {
        method: "POST", headers: { origin: "https://app.example" },
      });
      const response = await POST(request, { params: Promise.resolve({ id: crypto.randomUUID() }) });
      expect(response.status).toBe(503);
      expect(mocks.admit).not.toHaveBeenCalled();
    },
  );

  it("disables admission even with a configured canonical origin", async () => {
    vi.stubEnv("AUTH_URL", "https://app.example");
    vi.stubEnv("MANUAL_EXECUTION_ADMISSION_DISABLED", "true");
    const request = new Request("https://app.example/api/workflows/id/executions", {
      method: "POST", headers: { origin: "https://app.example" },
    });
    expect((await POST(request, { params: Promise.resolve({ id: crypto.randomUUID() }) })).status).toBe(503);
    expect(mocks.admit).not.toHaveBeenCalled();
  });
});

describe("Manual execution intent preconditions", () => {
  it.each([
    ["missing actor", { expectedActorId: undefined }, 400],
    ["missing workspace", { expectedWorkspaceId: undefined }, 400],
    ["malformed actor", { expectedActorId: "invalid" }, 400],
    ["malformed workspace", { expectedWorkspaceId: null }, 400],
    ["different actor", { expectedActorId: "c970f413-3697-4749-80a7-693bf66e39d1" }, 409],
    ["different workspace", { expectedWorkspaceId: "76659d19-586f-427f-ab78-756b6cd404fa" }, 409],
  ] as const)("rejects %s without entering admission", async (_label, changes, status) => {
    vi.stubEnv("AUTH_URL", "https://app.example");
    const request = new Request("https://app.example/api/workflows/id/executions", {
      method: "POST",
      headers: {
        origin: "https://app.example",
        "content-type": "application/json",
        "idempotency-key": crypto.randomUUID(),
      },
      body: JSON.stringify({
        publishedVersionId: crypto.randomUUID(),
        expectedActorId: mocks.actorId,
        expectedWorkspaceId: mocks.workspaceId,
        ...changes,
      }),
    });
    const result = await POST(request, { params: Promise.resolve({ id: crypto.randomUUID() }) });
    expect(result.status).toBe(status);
    if (status === 409) expect(await result.json()).toMatchObject({ code: "EXECUTION_CONTEXT_CHANGED" });
    expect(mocks.admit).not.toHaveBeenCalled();
  });
});

describe("Manual execution browser retry cutoff", () => {
  it.each([
    ["expired", String(Date.now() - 60_000), "retry_expired", 409, "EXECUTION_RETRY_EXPIRED"],
    ["malformed", "invalid", null, 400, undefined],
    ["too far ahead", String(Date.now() + 25 * 60 * 60_000), "invalid_retry_cutoff", 400, undefined],
  ] as const)("maps a %s cutoff to the appropriate result", async (_name, cutoff, reason, status, code) => {
    vi.stubEnv("AUTH_URL", "https://app.example");
    if (reason) mocks.admit.mockResolvedValueOnce({ ok: false, reason });
    const request = new Request("https://app.example/api/workflows/id/executions", {
      method: "POST",
      headers: {
        origin: "https://app.example",
        "content-type": "application/json",
        "idempotency-key": crypto.randomUUID(),
        "execution-retry-until": cutoff,
      },
      body: JSON.stringify({
        publishedVersionId: crypto.randomUUID(),
        expectedActorId: mocks.actorId,
        expectedWorkspaceId: mocks.workspaceId,
      }),
    });
    const response = await POST(request, { params: Promise.resolve({ id: crypto.randomUUID() }) });
    expect(response.status).toBe(status);
    expect((await response.json()).code).toBe(code);
    if (reason) expect(mocks.admit).toHaveBeenCalledWith(expect.objectContaining({ retryUntil: Number(cutoff) }));
    else expect(mocks.admit).not.toHaveBeenCalled();
  });
});
