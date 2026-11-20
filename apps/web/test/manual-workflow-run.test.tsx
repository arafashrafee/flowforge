import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ManualWorkflowRun } from "@/components/workflows/manual-workflow-run";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const props = {
  workflowId: crypto.randomUUID(),
  workflowName: "Onboarding",
  actorId: crypto.randomUUID(),
  workspaceId: crypto.randomUUID(),
  contextCheckedAt: Date.now(),
  version: { id: crypto.randomUUID(), number: 3, retryUntil: Date.now() + 60_000 },
  unavailableReason: "Publish a version to run this workflow.",
};

function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), { status });
}

function receipt() {
  return json({
    executionId: crypto.randomUUID(),
    status: "QUEUED",
    version: props.version.number,
    idempotencyExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  }, 202);
}

async function openRun(user = userEvent.setup()) {
  await user.click(screen.getByRole("button", { name: /run workflow|resume run request/i }));
  return within(screen.getByRole("dialog", { name: "Run workflow" }));
}

async function submitRun(user = userEvent.setup()) {
  const dialog = await openRun(user);
  await user.click(dialog.getByRole("button", { name: "Run workflow" }));
  return dialog;
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("Manual workflow run", () => {
  it("disables the action without an eligible version", () => {
    render(<ManualWorkflowRun {...props} version={null} />);
    expect(screen.getByRole("button", { name: "Run workflow" })).toBeDisabled();
    expect(screen.getByText(props.unavailableReason)).toBeInTheDocument();
  });

  it("opens and cancels with the keyboard and restores focus", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<ManualWorkflowRun {...props} />);
    const trigger = screen.getByRole("button", { name: "Run workflow" });
    await user.tab();
    expect(trigger).toHaveFocus();
    await user.keyboard("{Enter}");
    const dialog = within(screen.getByRole("dialog", { name: "Run workflow" }));
    expect(dialog.getByText(/Onboarding, version 3/)).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("queues once on rapid clicks and links to execution history", async () => {
    let resolveRequest!: (response: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { resolveRequest = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<ManualWorkflowRun {...props} />);
    const dialog = await openRun(user);
    const action = dialog.getByRole("button", { name: "Run workflow" });
    act(() => {
      fireEvent.click(action);
      fireEvent.click(action);
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(dialog.getByRole("status")).toHaveTextContent("Queueing workflow");
    await act(async () => resolveRequest(receipt()));
    expect(dialog.getByRole("status")).toHaveTextContent("Workflow queued");
    expect(dialog.getByRole("link", { name: "View execution history" })).toHaveAttribute("href", "/executions");
    await user.click(dialog.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(sessionStorage.length).toBe(0);
  });

  it("retries the exact request after a lost response, remount, and version change", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(receipt());
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const { unmount } = render(<ManualWorkflowRun {...props} />);
    const firstDialog = await submitRun(user);
    expect(await firstDialog.findByRole("alert")).toHaveTextContent(/could not confirm/);
    unmount();
    render(<ManualWorkflowRun {...props} version={null} />);
    const retryDialog = await openRun(user);
    expect(retryDialog.getByText(/version 3/)).toBeInTheDocument();
    await user.click(retryDialog.getByRole("button", { name: "Retry request" }));
    expect(retryDialog.getByRole("status")).toHaveTextContent("Workflow queued");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe(`/api/workflows/${props.workflowId}/executions`);
    expect(request.method).toBe("POST");
    expect(request.headers["idempotency-key"]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(JSON.parse(request.body)).toEqual({
      expectedActorId: props.actorId, expectedWorkspaceId: props.workspaceId, publishedVersionId: props.version.id,
    });
    expect(fetchMock.mock.calls[1][0]).toBe(url);
    expect(fetchMock.mock.calls[1][1].headers).toEqual(request.headers);
    expect(fetchMock.mock.calls[1][1].body).toBe(request.body);
  });

  it.each(["actorId", "workspaceId"] as const)("invalidates confirmation when %s changes", async (field) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(<ManualWorkflowRun {...props} />);
    const dialog = await openRun();
    rerender(<ManualWorkflowRun {...props} {...{ [field]: crypto.randomUUID() }} />);
    expect(dialog.getByRole("alert")).toHaveTextContent("Your account or workspace changed");
    expect(dialog.queryByRole("button", { name: "Run workflow" })).not.toBeInTheDocument();
    rerender(<ManualWorkflowRun {...props} />);
    expect(dialog.queryByRole("button", { name: "Run workflow" })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops on a context-changed 409 and preserves an earlier uncertain request", async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError("lost response"))
      .mockResolvedValueOnce(json({ code: "EXECUTION_CONTEXT_CHANGED" }, 409))
      .mockResolvedValueOnce(receipt());
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const { rerender } = render(<ManualWorkflowRun {...props} />);
    const dialog = await submitRun(user);
    const retry = await dialog.findByRole("button", { name: "Retry request" });
    const savedKey = sessionStorage.key(0)!;
    const saved = JSON.parse(sessionStorage.getItem(savedKey)!);
    await user.click(retry);
    expect(dialog.getByRole("alert")).toHaveTextContent("Your account or workspace changed");
    expect(dialog.queryByRole("button", { name: "Retry request" })).not.toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem(savedKey)!)).toEqual({ ...saved, contextRejectedAt: props.contextCheckedAt });
    await user.click(dialog.getByRole("button", { name: "Close" }));
    const stale = await openRun(user);
    expect(stale.getByRole("alert")).toHaveTextContent("Your account or workspace changed");
    expect(stale.queryByRole("button", { name: "Retry request" })).not.toBeInTheDocument();
    await user.click(stale.getByRole("button", { name: "Refresh workflow" }));
    expect(refresh).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    rerender(<ManualWorkflowRun {...props} contextCheckedAt={props.contextCheckedAt + 1} />);
    const fresh = await openRun(user);
    await user.click(fresh.getByRole("button", { name: "Retry request" }));
    expect(fresh.getByRole("status")).toHaveTextContent("Workflow queued");
    expect(fetchMock.mock.calls[2][1].headers).toEqual(fetchMock.mock.calls[0][1].headers);
    expect(fetchMock.mock.calls[2][1].body).toEqual(fetchMock.mock.calls[0][1].body);
  });

  it("retains a late success across navigation until the original context acknowledges it", async () => {
    let resolveRequest!: (response: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { resolveRequest = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const { unmount } = render(<ManualWorkflowRun {...props} />);
    await submitRun(user);
    unmount();
    await act(async () => resolveRequest(receipt()));
    render(<ManualWorkflowRun {...props} />);
    const dialog = await openRun(user);
    expect(dialog.getByRole("status")).toHaveTextContent("Workflow queued");
    expect(dialog.queryByRole("button", { name: "Run workflow" })).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Done" }));
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not retry a saved request past its expiry", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("offline"));
    vi.stubGlobal("fetch", fetchMock);
    render(<ManualWorkflowRun {...props} />);
    const dialog = await submitRun();
    vi.spyOn(Date, "now").mockReturnValue(props.version.retryUntil + 1);
    await userEvent.click(await dialog.findByRole("button", { name: "Retry request" }));
    expect(dialog.getByRole("alert")).toHaveTextContent("The retry window has ended");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("blocks an expired confirmation before creating an intent or sending a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const uuid = vi.spyOn(crypto, "randomUUID");
    render(<ManualWorkflowRun {...props} version={{ ...props.version, retryUntil: Date.now() - 1 }} />);
    const dialog = await submitRun();
    expect(dialog.getByRole("alert")).toHaveTextContent("This workflow page has expired");
    expect(dialog.getByRole("button", { name: "Refresh workflow" })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(uuid).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(0);
  });

  it("preserves the intent when a conflict response cannot be verified", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ error: "unexpected conflict" }, 409)).mockResolvedValueOnce(receipt());
    vi.stubGlobal("fetch", fetchMock);
    render(<ManualWorkflowRun {...props} />);
    const dialog = await submitRun();
    expect(await dialog.findByRole("alert")).toHaveTextContent(/could not confirm/);
    expect(dialog.queryByRole("button", { name: "Discard retry" })).not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Retry request" }));
    expect(dialog.getByRole("status")).toHaveTextContent("Workflow queued");
    expect(fetchMock.mock.calls[1][1].headers).toEqual(fetchMock.mock.calls[0][1].headers);
  });

  it("keeps a queued receipt when a different attempt returns a late rejection", async () => {
    let rejectOriginal!: (response: Response) => void;
    const original = new Promise<Response>((resolve) => { rejectOriginal = resolve; });
    const fetchMock = vi.fn().mockReturnValueOnce(original).mockResolvedValueOnce(receipt());
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const first = render(<ManualWorkflowRun {...props} />);
    await submitRun(user);
    first.unmount();

    const second = render(<ManualWorkflowRun {...props} />);
    const retryDialog = await openRun(user);
    await user.click(retryDialog.getByRole("button", { name: "Retry request" }));
    expect(retryDialog.getByRole("status")).toHaveTextContent("Workflow queued");
    await act(async () => rejectOriginal(json({ code: "EXECUTION_CONTEXT_CHANGED" }, 409)));
    second.unmount();

    render(<ManualWorkflowRun {...props} />);
    expect((await openRun(user)).getByRole("status")).toHaveTextContent("Workflow queued");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].headers).toEqual(fetchMock.mock.calls[0][1].headers);
  });
});
