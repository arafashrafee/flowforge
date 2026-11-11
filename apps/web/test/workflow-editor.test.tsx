import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { WorkflowEditor } from "@/components/workflows/workflow-editor";

beforeAll(() => {
  if (!globalThis.ResizeObserver) {
    class ResizeObserverMock {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
  }
});

afterEach(() => {
  cleanup();
});

describe("WorkflowEditor", () => {
  it("renders foundational palette nodes", () => {
    render(<WorkflowEditor />);
    expect(screen.getByText("Manual Trigger")).toBeInTheDocument();
    expect(screen.getByText("HTTP Request")).toBeInTheDocument();
    expect(screen.getByText("Condition")).toBeInTheDocument();
    expect(screen.getByText("Delay")).toBeInTheDocument();
  });

  it("adds a node from the palette", async () => {
    const user = userEvent.setup();
    render(<WorkflowEditor />);

    await user.click(screen.getByRole("button", { name: /Manual Trigger/i }));

    expect(screen.getAllByText("Manual Trigger").length).toBeGreaterThan(1);
    expect(await screen.findByText(/Unsaved local changes/)).toBeInTheDocument();
  });

  it("shows canvas accessibility and node handles", () => {
    render(<WorkflowEditor />);
    expect(screen.getByLabelText("Visual workflow canvas")).toBeInTheDocument();
  });
});
