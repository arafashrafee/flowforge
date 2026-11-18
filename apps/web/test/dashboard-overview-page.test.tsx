import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/server/authorization", () => ({ requireOrganizationPermission: mocks.authorize }));
vi.mock("@/lib/server/repositories/dashboard-overview", () => ({ readDashboardOverview: mocks.read }));
import OverviewPage from "@/app/(dashboard)/page";
import DashboardLoading from "@/app/(dashboard)/loading";

beforeEach(() => {
  mocks.authorize.mockReset().mockResolvedValue({ organizationId: "authorized-org" });
  mocks.read.mockReset();
});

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
});
