import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkflowPublishing } from "@/components/workflows/workflow-publishing";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const props = { workflowId: "workflow-a", revision: 4, blockedReason: null, canPublish: true, canWrite: true, hasUnsavedChanges: false, onConflict: vi.fn(), onRestored: vi.fn() };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("WorkflowPublishing", () => {
  it("publishes the saved revision and refreshes history", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ version: 2 }, 201)).mockResolvedValueOnce(json({ activeVersionId: "version-2", versions: [{ id: "version-2", version: 2, active: true, publishedAt: "2026-11-11T00:00:00Z", user: { name: "Publisher", email: "p@example.com" } }] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<WorkflowPublishing {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Publish workflow" }));
    expect(await screen.findByText("Published version 2.")).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledOnce();
    expect(await screen.findByRole("button", { name: "View version 2" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/workflows/workflow-a/publish", expect.objectContaining({ method: "POST", body: JSON.stringify({ revision: 4 }) }));
  });

  it("blocks unsaved changes and hides publishing without permission", () => {
    const { rerender } = render(<WorkflowPublishing {...props} blockedReason="Save draft before publishing." />);
    expect(screen.getByRole("button", { name: "Publish workflow" })).toBeDisabled();
    rerender(<WorkflowPublishing {...props} canPublish={false} />);
    expect(screen.queryByRole("button", { name: "Publish workflow" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Version history" })).toBeEnabled();
  });

  it.each([403, 404, 409, 422])("shows publish failure %s without a success notice", async (status) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: "Publish rejected", currentRevision: 5 }, status)));
    render(<WorkflowPublishing {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Publish workflow" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Publish rejected");
    expect(screen.queryByText(/Published version/)).not.toBeInTheDocument();
    if (status === 409) expect(props.onConflict).toHaveBeenCalledWith(5);
    else expect(props.onConflict).not.toHaveBeenCalled();
  });

  it("handles network failure and allows retry", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Network unavailable")));
    render(<WorkflowPublishing {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Publish workflow" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Network unavailable");
    expect(screen.getByRole("button", { name: "Publish workflow" })).toBeEnabled();
  });

  it("loads a read-only snapshot without saving the draft", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ activeVersionId: null, versions: [{ id: "version-1", version: 1, active: false, publishedAt: "2026-11-11T00:00:00Z", user: null }] })).mockResolvedValueOnce(json({ version: { version: 1, content: { schemaVersion: 1, nodes: [], edges: [] } } }));
    vi.stubGlobal("fetch", fetchMock);
    render(<WorkflowPublishing {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Version history" }));
    await userEvent.click(await screen.findByRole("button", { name: "View version 1" }));
    expect(await screen.findByLabelText("Version 1 snapshot")).toHaveTextContent('"schemaVersion": 1');
    expect(fetchMock.mock.calls).toEqual([["/api/workflows/workflow-a/versions"], ["/api/workflows/workflow-a/versions/1"]]);
  });

  it("retries history failures and shows the empty state", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({}, 500)).mockResolvedValueOnce(json({ activeVersionId: null, versions: [] })));
    render(<WorkflowPublishing {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Version history" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load version history");
    await userEvent.click(screen.getByRole("button", { name: "Refresh history" }));
    expect(await screen.findByText("No published versions yet.")).toBeInTheDocument();
  });

  it("requires explicit confirmation to restore and updates the editor draft", async () => {
    const content = { schemaVersion: 1, nodes: [], edges: [] };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ activeVersionId: "v2", versions: [{ id: "v1", version: 1, active: false, publishedAt: "2026-11-11T00:00:00Z", user: null }] }))
      .mockResolvedValueOnce(json({ draft: content, revision: 5 }))
      .mockResolvedValueOnce(json({ activeVersionId: "v2", versions: [{ id: "v1", version: 1, active: false, publishedAt: "2026-11-11T00:00:00Z", user: null }] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<WorkflowPublishing {...props} hasUnsavedChanges />);
    await userEvent.click(screen.getByRole("button", { name: "Version history" }));
    await userEvent.click(await screen.findByRole("button", { name: "Restore to draft" }));
    expect(await screen.findByText(/discards unsaved canvas changes/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Confirm restore" }));
    expect(await screen.findByText("Restored version 1 to the editable draft.")).toBeInTheDocument();
    expect(props.onRestored).toHaveBeenCalledWith(content, 5);
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/workflows/workflow-a/versions/1/restore", expect.objectContaining({ body: JSON.stringify({ revision: 4 }) }));
  });

  it("confirms activation and shows the active version", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ activeVersionId: "v2", versions: [{ id: "v1", version: 1, active: false, publishedAt: "2026-11-11T00:00:00Z", user: null }, { id: "v2", version: 2, active: true, publishedAt: "2026-11-11T00:00:00Z", user: null }] }))
      .mockResolvedValueOnce(json({ activeVersionId: "v1" }))
      .mockResolvedValueOnce(json({ activeVersionId: "v1", versions: [{ id: "v1", version: 1, active: true, publishedAt: "2026-11-11T00:00:00Z", user: null }, { id: "v2", version: 2, active: false, publishedAt: "2026-11-11T00:00:00Z", user: null }] }));
    vi.stubGlobal("fetch", fetchMock);
    render(<WorkflowPublishing {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "Version history" }));
    await userEvent.click(await screen.findByRole("button", { name: "Activate version" }));
    expect(await screen.findByText(/changes the live version pointer/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Confirm activate" }));
    expect(refresh).toHaveBeenCalledOnce();
    expect(await screen.findByText("Version 1 is now active.")).toBeInTheDocument();
    expect(screen.getByLabelText("Version 1 is active")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/workflows/workflow-a/versions/1/activate", expect.objectContaining({ body: JSON.stringify({ expectedActiveVersionId: "v2" }) }));
  });
});
