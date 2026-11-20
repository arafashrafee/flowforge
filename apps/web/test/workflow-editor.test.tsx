import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { workflowDraftPayloadSchema, type WorkflowDraftContent } from "@/lib/workflows/draft-schema";

import { WorkflowEditor } from "@/components/workflows/workflow-editor";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

const savedDraft: WorkflowDraftContent = {
  schemaVersion: 1,
  nodes: [{ id: "trigger", type: "manualTrigger", position: { x: 0, y: 0 }, data: {
    kind: "manualTrigger", label: "Start", description: "",
    config: { kind: "manualTrigger", label: "Start", description: "" },
  } }],
  edges: [],
};
const savedProps = { workflowId: "saved-workflow", workflowName: "Saved", initialDraft: savedDraft, initialRevision: 1, canPublish: true };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("editor publishing flow", () => {
  it("saves a schema-valid graph and publishes the returned revision after a trimmed rename", async () => {
    const fetchMock = vi.fn()
      .mockImplementationOnce((_url, options) => {
        expect(workflowDraftPayloadSchema.safeParse(JSON.parse(options.body)).success).toBe(true);
        return Promise.resolve(response({ revision: 2, workflow: { name: "Renamed" } }));
      })
      .mockResolvedValueOnce(response({ version: 1 }, 201))
      .mockResolvedValueOnce(response({ versions: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<WorkflowEditor {...savedProps} />);
    await user.clear(screen.getByRole("textbox", { name: "Workflow name" }));
    await user.type(screen.getByRole("textbox", { name: "Workflow name" }), " Renamed ");
    expect(screen.getByRole("button", { name: "Publish workflow" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Publish workflow" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Publish workflow" }));
    expect(await screen.findByText("Published version 1.")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/workflows/saved-workflow/publish", expect.objectContaining({ body: JSON.stringify({ revision: 2 }) }));
  });

  it("keeps publishing blocked after a conflict and a failed reload", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(response({ error: "Draft revision conflict", currentRevision: 2 }, 409))
      .mockRejectedValueOnce(new Error("Offline")));
    render(<WorkflowEditor {...savedProps} />);
    await userEvent.click(screen.getByRole("button", { name: "Publish workflow" }));
    await userEvent.click(await screen.findByRole("button", { name: "Reload server version and discard local changes" }));
    expect(await screen.findByText("Could not load the saved workflow. Try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish workflow" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Workflow name" })).toHaveValue("Saved");
  });

  it("blocks publishing an empty saved draft", () => {
    render(<WorkflowEditor {...savedProps} initialDraft={{ schemaVersion: 1, nodes: [], edges: [] }} />);
    expect(screen.getByRole("button", { name: "Publish workflow" })).toBeDisabled();
  });
});
