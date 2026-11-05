import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkflowsTable } from "@/components/workflows/workflows-table";
import { DEMO_WORKFLOWS } from "@/lib/fixtures/demo";

const bodyRows = () => {
  const table = screen.getByRole("table", { name: /demo workflows/i });
  const body = table.querySelector("tbody") as HTMLTableSectionElement;
  return within(body).getAllByRole("row");
};

describe("WorkflowsTable interactions", () => {
  it("renders all fixture rows by default", () => {
    render(<WorkflowsTable workflows={DEMO_WORKFLOWS} />);
    expect(bodyRows()).toHaveLength(DEMO_WORKFLOWS.length);
  });

  it("filters by search query (name and description)", async () => {
    const user = userEvent.setup();
    render(<WorkflowsTable workflows={DEMO_WORKFLOWS} />);

    await user.type(screen.getByLabelText("Search workflows"), "crm");
    expect(bodyRows()).toHaveLength(1);
    expect(within(bodyRows()[0]!).getByText(/Order → CRM sync/)).toBeInTheDocument();

    await user.clear(screen.getByLabelText("Search workflows"));
    // matches description of the digest fixture
    await user.type(screen.getByLabelText("Search workflows"), "scheduled summary");
    expect(bodyRows()).toHaveLength(1);
  });

  it("shows an accessible empty state when the query matches nothing", async () => {
    const user = userEvent.setup();
    render(<WorkflowsTable workflows={DEMO_WORKFLOWS} />);

    await user.type(screen.getByLabelText("Search workflows"), "zzzz-unmatched");
    expect(screen.getByText("No workflows match")).toBeInTheDocument();
    // The table is replaced by the empty state, so no table role remains.
    expect(screen.queryByRole("table", { name: /demo workflows/i })).toBeNull();
  });

  it("filters by status chips (aria-pressed)", async () => {
    const user = userEvent.setup();
    render(<WorkflowsTable workflows={DEMO_WORKFLOWS} />);

    await user.click(screen.getByRole("button", { name: "Draft" }));
    expect(bodyRows()).toHaveLength(1);
    expect(within(bodyRows()[0]!).getByText("Draft")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Published" }));
    expect(bodyRows()).toHaveLength(1);
    expect(within(bodyRows()[0]!).getByText(/Daily digest email/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All" }));
    expect(bodyRows()).toHaveLength(DEMO_WORKFLOWS.length);
  });

  it("sorts by name ascending then descending", async () => {
    const user = userEvent.setup();
    render(<WorkflowsTable workflows={DEMO_WORKFLOWS} />);

    await user.click(screen.getByRole("button", { name: "Sort by Name" }));
    expect(within(bodyRows()[0]!).getByText(/Daily digest email/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sort by Name" }));
    expect(within(bodyRows()[0]!).getByText(/Order → CRM sync/)).toBeInTheDocument();
  });

  it("marks sortable headers with aria-sort and toggles direction", async () => {
    const user = userEvent.setup();
    render(<WorkflowsTable workflows={DEMO_WORKFLOWS} />);

    // aria-sort lives on the <th>; its name comes from the nested sort button
    const sortButton = screen.getByRole("button", { name: "Sort by Name" });
    const nameHeader = sortButton.closest("th") as HTMLTableCellElement;
    expect(nameHeader).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Sort by Name" }));
    expect(nameHeader.getAttribute("aria-sort")).toBe("ascending");

    await user.click(screen.getByRole("button", { name: "Sort by Name" }));
    expect(nameHeader.getAttribute("aria-sort")).toBe("descending");
  });
});
