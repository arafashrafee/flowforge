import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ExecutionsTable } from "@/components/executions/executions-table";
import { DEMO_EXECUTIONS } from "@/lib/fixtures/demo";

const bodyRows = () => {
  const table = screen.getByRole("table", { name: /demo execution history/i });
  const body = table.querySelector("tbody") as HTMLTableSectionElement;
  // includes detail <tr> rows — filter to top-level ones by cells count
  return within(body).getAllByRole("row").filter((r) => r.children.length >= 2);
};

describe("ExecutionsTable interactions", () => {
  it("renders all fixture rows, newest first by default", () => {
    render(<ExecutionsTable executions={DEMO_EXECUTIONS} />);
    expect(bodyRows()).toHaveLength(DEMO_EXECUTIONS.length);
    const first = bodyRows()[0]!;
    expect(within(first).getByText(/Order → CRM sync/)).toBeInTheDocument();
  });

  it("filters by status via aria-pressed chips", async () => {
    const user = userEvent.setup();
    render(<ExecutionsTable executions={DEMO_EXECUTIONS} />);

    await user.click(screen.getByRole("button", { name: "Success" }));
    const rows = bodyRows();
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(within(row).getByText("Success")).toBeInTheDocument();
    }

    await user.click(screen.getByRole("button", { name: "All" }));
    expect(bodyRows()).toHaveLength(DEMO_EXECUTIONS.length);
  });

  it("expands a row to reveal the log preview, one at a time", async () => {
    const user = userEvent.setup();
    render(<ExecutionsTable executions={DEMO_EXECUTIONS} />);

    const toggleFor = (at: string) =>
      screen.getByRole("button", { name: new RegExp(at) });

    const firstToggle = toggleFor("12:04");
    expect(firstToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Log preview · synthetic fixture")).toBeNull();

    await user.click(firstToggle);
    expect(firstToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByText("Log preview · synthetic fixture")).toHaveLength(1);
    expect(screen.getByText(/node:condition/)).toBeInTheDocument();

    // Opening a second row collapses the first
    await user.click(toggleFor("11:47"));
    expect(firstToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getAllByText("Log preview · synthetic fixture")).toHaveLength(1);

    await user.click(toggleFor("11:47"));
    expect(screen.queryByText("Log preview · synthetic fixture")).toBeNull();
  });

  it("sorts by duration ascending with running jobs last", async () => {
    const user = userEvent.setup();
    render(<ExecutionsTable executions={DEMO_EXECUTIONS} />);

    await user.click(screen.getByRole("button", { name: "Sort by Duration" }));
    const rows = bodyRows();
    // durations: 0.4s, 0.8s, 0.9s, 1.2s, then the running row last
    expect(within(rows[0]!).getByText("0.4s")).toBeInTheDocument();
    expect(within(rows[rows.length - 1]!).getByText("—")).toBeInTheDocument();
  });
});
