import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ admit: vi.fn() }));
vi.mock("@/lib/server/authorization", () => ({
  requireApiOrganizationContext: async () => ({ context: { organizationId: "workspace", userId: "actor" } }),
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
