import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { analyticsWindow } from "@/lib/execution-analytics";

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/server/authorization", () => ({ requireOrganizationPermission: mocks.authorize }));
vi.mock("@/lib/server/repositories/execution-analytics", () => ({ readExecutionAnalytics: mocks.read }));

import AnalyticsPage from "@/app/(dashboard)/analytics/page";
import AnalyticsLoading from "@/app/(dashboard)/analytics/loading";

const now = new Date("2025-03-09T23:59:59.999Z");
const page = (days?: string | string[]) => AnalyticsPage({ searchParams: Promise.resolve({ days }) });

beforeEach(() => {
  mocks.authorize.mockReset().mockResolvedValue({ organizationId: "authorized-org" });
  mocks.read.mockReset();
});

describe("Live execution analytics", () => {
  it("uses UTC calendar boundaries across a daylight-saving transition", () => {
    for (const days of [7, 30, 90] as const) {
      const window = analyticsWindow(days, now);
      const next = analyticsWindow(days, new Date("2025-03-10T00:00:00.000Z"));
      expect(window.daily).toHaveLength(days);
      expect(window.daily.at(-1)?.day).toBe("2025-03-09");
      expect(window.endDay).toBe("2025-03-10");
      expect(next.daily.at(-1)?.day).toBe("2025-03-10");
      expect(next.daily.slice(0, -1)).toEqual(window.daily.slice(1));
    }
    expect(analyticsWindow(7, now).startDay).toBe("2025-03-03");
  });

  it("requires workflow read permission before querying", async () => {
    mocks.authorize.mockRejectedValue(new Error("unauthorized"));
    await expect(page("7")).rejects.toThrow("unauthorized");
    expect(mocks.authorize).toHaveBeenCalledWith("workflow:read");
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("rejects duplicate or unsupported date ranges without querying", async () => {
    render(await page(["7", "90"]));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a valid date range.");
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("renders date navigation, chart summary, and exact daily counts", async () => {
    const data = analyticsWindow(7, now);
    data.daily[0]!.count = 4;
    mocks.read.mockResolvedValue({ ...data, total: 4, successRate: 0.5,
      statuses: { QUEUED: 1, RUNNING: 1, COMPLETED: 1, FAILED: 1 } });
    render(await page("7"));
    expect(mocks.read).toHaveBeenCalledWith("authorized-org", 7);
    const range = screen.getByRole("navigation", { name: "Date range" });
    expect(within(range).getByRole("link", { name: "Last 7 days" })).toHaveAttribute("aria-current", "page");
    expect(within(range).getByRole("link", { name: "Last 30 days" })).toHaveAttribute("href", "/analytics?days=30");
    expect(within(range).getByRole("link", { name: "Last 90 days" })).toHaveAttribute("href", "/analytics?days=90");
    expect(screen.getByRole("img", { name: /4 total runs/ })).toBeInTheDocument();
    expect(screen.getByText("View daily counts (UTC)")).toBeInTheDocument();
    expect(screen.getByText("50%")).toBeInTheDocument();
    expect(screen.getByText("Current status of runs created in this window.")).toBeInTheDocument();
  });

  it("shows empty data and a missing terminal rate", async () => {
    mocks.read.mockResolvedValue({ ...analyticsWindow(30, now), total: 0, successRate: null,
      statuses: { QUEUED: 0, RUNNING: 0, COMPLETED: 0, FAILED: 0 } });
    render(await page());
    expect(mocks.read).toHaveBeenCalledWith("authorized-org", 30);
    expect(screen.getByText("No executions created in this window.")).toBeInTheDocument();
    expect(screen.getByText("No completed or failed runs in this cohort.")).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  it("announces loading and hides database error details", async () => {
    mocks.read.mockRejectedValue(new Error("PRIVATE_SQL_ERROR"));
    render(<AnalyticsLoading />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading execution analytics");
    render(await page("90"));
    expect(screen.getByRole("alert")).toHaveTextContent("Execution analytics are temporarily unavailable.");
    expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "/analytics?days=90");
    expect(screen.queryByText("PRIVATE_SQL_ERROR")).toBeNull();
  });
});
