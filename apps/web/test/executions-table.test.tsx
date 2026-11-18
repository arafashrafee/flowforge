import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { ExecutionsTable } from "@/components/executions/executions-table";
import Loading from "@/app/(dashboard)/executions/loading";
import { EXECUTION_STATUSES, executionHistoryQuerySchema, executionDuration, type ExecutionHistoryItem } from "@/lib/execution-history";

const records: ExecutionHistoryItem[] = EXECUTION_STATUSES.map((status, i) => ({
  id: `run-${i}`, workflowName: `Persisted workflow ${i}`, version: i + 1, status,
  createdAt: "2026-11-17T12:00:00.000Z", startedAt: i ? "2026-11-17T12:00:01.000Z" : null,
  finishedAt: i >= 2 ? "2026-11-17T12:00:02.250Z" : null,
  durationMs: i >= 2 ? 1250 : null, resumeAt: null,
  failureSummary: status === "FAILED" ? "Execution failed." : null,
}));

describe("Persisted execution history", () => {
  it("renders all real statuses and safe details without synthetic logs", () => {
    render(<ExecutionsTable executions={records} query={{ status: "all", limit: 25 }} nextHref={null} />);
    const table = screen.getByRole("table", { name: /persisted execution history/i });
    expect(within(table).getAllByRole("row")).toHaveLength(5);
    for (const label of ["Queued", "Running", "Completed", "Failed"]) expect(within(table).getByText(label)).toBeInTheDocument();
    expect(screen.getByText("Version 4")).toBeInTheDocument();
    expect(screen.getAllByText("1.3 s")).toHaveLength(2);
    expect(screen.getByText("Execution failed.")).toBeInTheDocument();
    expect(screen.queryByText(/synthetic|demo|log preview/i)).toBeNull();
    expect(table.querySelectorAll("details summary")).toHaveLength(4);
  });

  it("keeps the scrollable table keyboard reachable and full detail labels accessible", () => {
    const workflowName = "A complete workflow name that remains available when the mobile table scrolls";
    render(<ExecutionsTable executions={[{ ...records[2]!, workflowName }]} query={{ status: "all", limit: 25 }} nextHref={null} />);
    const region = screen.getByRole("region", { name: "Execution history table" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(within(region).getByRole("table", { name: /persisted execution history/i })).toBeInTheDocument();
    expect(within(region).getByText(workflowName)).toBeInTheDocument();
    const summary = region.querySelector("summary")!;
    expect(summary).toHaveAccessibleName(`Details for ${workflowName}, 2026-11-17 12:00:00 UTC`);
    expect(summary.closest("details")).toBeInTheDocument();
  });

  it("uses a labelled GET filter which drops the old cursor", () => {
    render(<ExecutionsTable executions={records} query={{ status: "FAILED", limit: 2, cursor: "old" }} nextHref="/executions?cursor=next" />);
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("FAILED");
    const form = screen.getByRole("button", { name: "Apply filter" }).closest("form")!;
    expect(form).toHaveAttribute("method", "get");
    expect(form.querySelector('[name="cursor"]')).toBeNull();
    expect(screen.getByRole("link", { name: "Latest runs" })).toHaveAttribute("href", "/executions?status=FAILED&limit=2");
    expect(screen.getByRole("link", { name: "Older runs" })).toHaveAttribute("href", "/executions?cursor=next");
  });

  it("renders an accessible empty state and loading status", () => {
    render(<ExecutionsTable executions={[]} query={{ status: "all", limit: 25 }} nextHref={null} />);
    expect(screen.getByText("No executions found")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    render(<Loading />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading execution history");
  });
});

describe("History query and duration boundaries", () => {
  it("bounds filters/page sizes and rejects ambiguous or unknown inputs", () => {
    expect(executionHistoryQuerySchema.parse({})).toEqual({ status: "all", limit: 25 });
    for (const status of EXECUTION_STATUSES) expect(executionHistoryQuerySchema.parse({ status }).status).toBe(status);
    for (const value of [{ status: "success" }, { status: ["FAILED", "RUNNING"] }, { limit: "0" }, { limit: "51" }, { limit: "1.5" }, { limit: "1e1" }, { limit: 1.5 }, { limit: true }, { cursor: "" }, { cursor: "bad=" }, { cursor: "a".repeat(513) }, { organizationId: "foreign" }]) {
      expect(executionHistoryQuerySchema.safeParse(value).success).toBe(false);
    }
    expect(executionHistoryQuerySchema.parse({ limit: "50" }).limit).toBe(50);
    expect(executionDuration(null)).toBe("—");
    expect(executionDuration(0)).toBe("0 ms");
  });
});
