import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), read: vi.fn(), workflows: vi.fn() }));
vi.mock("@/lib/server/authorization", () => ({ requireOrganizationPermission: mocks.authorize }));
vi.mock("@/lib/server/repositories/dashboard-overview", () => ({ readDashboardOverview: mocks.read }));
vi.mock("@/lib/server/repositories/workflows", () => ({ listRecentWorkflowsForOrganization: mocks.workflows }));
vi.mock("@/components/analytics/activity-preview", () => ({ ActivityPreview: () => null }));
import OverviewPage from "@/app/(dashboard)/page";
import DashboardLoading from "@/app/(dashboard)/loading";

beforeEach(() => {
  mocks.authorize.mockReset().mockResolvedValue({ organizationId: "authorized-org" });
  mocks.read.mockReset();
  mocks.workflows.mockReset().mockResolvedValue([]);
});

const overview = {
  workflowCount: 0,
  executionCount: 0,
  successRate: null,
  counts: { QUEUED: 0, RUNNING: 0, COMPLETED: 0, FAILED: 0 },
  recentExecutions: [],
};

describe("Dashboard overview states", () => {
  it("requires workflow read permission before querying", async () => {
    mocks.authorize.mockRejectedValue(new Error("redirect"));
    await expect(OverviewPage()).rejects.toThrow("redirect");
    expect(mocks.authorize).toHaveBeenCalledWith("workflow:read");
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("provides a loading announcement without invented counts", () => {
    const { container } = render(<DashboardLoading />);
    expect(container.querySelector('[aria-busy="true"]')).toHaveTextContent("Loading dashboard");
    expect(screen.queryByText("Success rate")).toBeNull();
  });

  it("uses the authorized workspace and hides raw errors", async () => {
    mocks.read.mockRejectedValue(new Error("PRIVATE_DB_ERROR"));
    render(await OverviewPage());
    expect(mocks.read).toHaveBeenCalledWith("authorized-org");
    expect(screen.getByRole("alert")).toHaveTextContent("Dashboard metrics are temporarily unavailable");
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/");
    expect(screen.queryByText("PRIVATE_DB_ERROR")).toBeNull();
  });

  it("shows no sample workflows in an empty workspace", async () => {
    mocks.read.mockResolvedValue(overview);
    render(await OverviewPage());
    expect(mocks.workflows).toHaveBeenCalledWith("authorized-org");
    expect(screen.getByRole("link", { name: "Create your first workflow" })).toHaveAttribute("href", "/workflows/new");
    expect(screen.queryByText(/demo data|sample workflows|fixture/i)).toBeNull();
  });

  it("lists the workspace's own recent workflows with their publish state", async () => {
    mocks.read.mockResolvedValue({ ...overview, workflowCount: 2 });
    mocks.workflows.mockResolvedValue([
      { id: "wf-1", name: "Invoice sync", updatedAt: new Date("2026-12-01T10:00:00.439Z"), activeVersionId: "v-1" },
      { id: "wf-2", name: "Draft idea", updatedAt: new Date("2026-12-02T10:00:00Z"), activeVersionId: null },
    ]);
    render(await OverviewPage());
    const list = screen.getByRole("list", { name: "Recently updated workflows" });
    expect(list.querySelectorAll("li")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Invoice sync" })).toHaveAttribute("href", "/workflows/wf-1/edit");
    expect(screen.getByText("Published")).toBeInTheDocument();
    expect(screen.getByText("Draft")).toBeInTheDocument();
    expect(screen.getByText("2026-12-01 10:00:00 UTC")).toBeInTheDocument();
  });
});
