"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { WorkflowDraftContent } from "@/lib/workflows/draft-schema";

type Version = {
  id: string;
  version: number;
  active: boolean;
  publishedAt: string;
  user: { name: string | null; email: string } | null;
};

type Props = {
  workflowId: string;
  revision: number | null;
  blockedReason: string | null;
  canPublish: boolean;
  canWrite: boolean;
  hasUnsavedChanges: boolean;
  onConflict: (currentRevision?: number) => void;
  onRestored: (content: WorkflowDraftContent, revision: number) => void;
};

const buttonClass = "rounded-xl border border-border px-3 py-2 text-sm disabled:opacity-50";

export function WorkflowPublishing({ workflowId, revision, blockedReason, canPublish, canWrite, hasUnsavedChanges, onConflict, onRestored }: Props) {
  const router = useRouter();
  const [publishing, setPublishing] = useState(false);
  const publishLock = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [activeVersionId, setActiveVersionId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<{ version: number; content: WorkflowDraftContent } | null>(null);
  const [confirmation, setConfirmation] = useState<{ action: "restore" | "activate"; version: Version } | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const requestId = useRef(0);

  async function loadHistory() {
    const request = ++requestId.current;
    setLoading(true);
    setHistoryError(null);
    setSnapshot(null);
    try {
      const response = await fetch(`/api/workflows/${workflowId}/versions`);
      if (!response.ok) throw new Error("Could not load version history. Try again.");
      const result = await response.json() as { versions: Version[]; activeVersionId: string | null };
      if (request === requestId.current) {
        setVersions(result.versions);
        setActiveVersionId(result.activeVersionId);
      }
    } catch (cause) {
      if (request === requestId.current) setHistoryError(cause instanceof Error ? cause.message : "Could not load version history.");
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }

  async function viewVersion(version: number) {
    const request = ++requestId.current;
    setLoading(true);
    setSnapshot(null);
    setHistoryError(null);
    try {
      const response = await fetch(`/api/workflows/${workflowId}/versions/${version}`);
      if (!response.ok) throw new Error("Could not load this version. Select it to retry.");
      const result = await response.json() as { version: { version: number; content: WorkflowDraftContent } };
      if (request === requestId.current) setSnapshot(result.version);
    } catch (cause) {
      if (request === requestId.current) setHistoryError(cause instanceof Error ? cause.message : "Could not load this version.");
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }

  async function publish() {
    if (publishLock.current || blockedReason || !canPublish || revision === null) return;
    publishLock.current = true;
    setPublishing(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/workflows/${workflowId}/publish`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision }),
      });
      const result = await response.json() as { version?: number; error?: string; currentRevision?: number };
      if (response.status === 409) onConflict(result.currentRevision);
      if (!response.ok) throw new Error(result.error ?? "Could not publish workflow. Try again.");
      router.refresh();
      setNotice(`Published version ${result.version}.`);
      setOpen(true);
      await loadHistory();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not publish workflow. Try again.");
    } finally {
      publishLock.current = false;
      setPublishing(false);
    }
  }

  async function confirmAction() {
    if (!confirmation || actionBusy) return;
    setActionBusy(true);
    setHistoryError(null);
    try {
      if (confirmation.action === "restore") {
        if (revision === null) throw new Error("Save the draft before restoring a version.");
        const response = await fetch(`/api/workflows/${workflowId}/versions/${confirmation.version.version}/restore`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ revision }),
        });
        const result = await response.json() as { draft?: WorkflowDraftContent; revision?: number; currentRevision?: number; error?: string };
        if (response.status === 409) onConflict(result.currentRevision);
        if (!response.ok || !result.draft || typeof result.revision !== "number") throw new Error(result.error ?? "Could not restore this version.");
        onRestored(result.draft, result.revision);
        setNotice(`Restored version ${confirmation.version.version} to the editable draft.`);
      } else {
        const response = await fetch(`/api/workflows/${workflowId}/versions/${confirmation.version.version}/activate`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expectedActiveVersionId: activeVersionId }),
        });
        const result = await response.json() as { activeVersionId?: string; error?: string };
        if (!response.ok || !result.activeVersionId) throw new Error(result.error ?? "Could not activate this version.");
        router.refresh();
        setActiveVersionId(result.activeVersionId);
        setNotice(`Version ${confirmation.version.version} is now active.`);
      }
      setConfirmation(null);
      await loadHistory();
    } catch (cause) {
      setHistoryError(cause instanceof Error ? cause.message : "Could not update workflow version.");
    } finally {
      setActionBusy(false);
    }
  }

  return (
    <section aria-label="Publishing and version history" className="grid gap-3 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-2">
        {canPublish ? <button type="button" className={buttonClass} disabled={publishing || !!blockedReason || revision === null} onClick={() => void publish()}>{publishing ? "Publishing..." : "Publish workflow"}</button> : null}
        <button type="button" className={buttonClass} aria-expanded={open} onClick={() => {
          setOpen(!open);
          if (!open) void loadHistory();
        }}>Version history</button>
        {blockedReason && canPublish ? <p className="text-xs text-muted-foreground">{blockedReason}</p> : null}
      </div>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      {open ? <div className="grid gap-3">
        <div><button type="button" className={buttonClass} disabled={loading} onClick={() => void loadHistory()}>Refresh history</button></div>
        {loading ? <p role="status">Loading version history...</p> : null}
        {historyError ? <p role="alert" className="text-destructive">{historyError}</p> : null}
        {!loading && versions?.length === 0 ? <p>No published versions yet.</p> : null}
        <ul className="grid gap-2">
          {versions?.map((version) => <li key={version.version} className="flex flex-wrap items-center gap-3">
            <button type="button" className={buttonClass} onClick={() => void viewVersion(version.version)}>View version {version.version}</button>
            {version.active || version.id === activeVersionId ? <span aria-label={`Version ${version.version} is active`} className="rounded-full bg-primary/10 px-2 py-1 text-xs">Active</span> : null}
            <span className="text-xs text-muted-foreground">{new Date(version.publishedAt).toLocaleString()} · {version.user?.name ?? version.user?.email ?? "Unknown publisher"}</span>
            {canWrite ? <button type="button" className={buttonClass} disabled={actionBusy || revision === null} onClick={() => setConfirmation({ action: "restore", version })}>Restore to draft</button> : null}
            {canPublish && !version.active && version.id !== activeVersionId ? <button type="button" className={buttonClass} disabled={actionBusy} onClick={() => setConfirmation({ action: "activate", version })}>Activate version</button> : null}
          </li>)}
        </ul>
        {confirmation ? <div role="group" aria-label={`${confirmation.action} version ${confirmation.version.version} confirmation`} className="grid gap-2 rounded-xl border border-border p-3">
          <p>{confirmation.action === "restore"
            ? `Restore version ${confirmation.version.version} into the editable draft? This replaces the saved draft${hasUnsavedChanges ? " and discards unsaved canvas changes" : ""}. Published history and the active version will not change.`
            : `Activate version ${confirmation.version.version}? This changes the live version pointer; published history and the editable draft will not change.`}</p>
          <div className="flex gap-2">
            <button type="button" className={buttonClass} disabled={actionBusy} onClick={() => void confirmAction()}>{actionBusy ? "Applying..." : `Confirm ${confirmation.action}`}</button>
            <button type="button" className={buttonClass} disabled={actionBusy} onClick={() => setConfirmation(null)}>Cancel</button>
          </div>
        </div> : null}
        {snapshot ? <div className="min-w-0">
          <h3 className="font-medium">Version {snapshot.version} — read-only snapshot</h3>
          <p className="text-xs text-muted-foreground">Viewing this snapshot does not change your draft.</p>
          <pre aria-label={`Version ${snapshot.version} snapshot`} className="mt-2 max-h-80 overflow-auto rounded-xl bg-muted p-3 text-xs">{JSON.stringify(snapshot.content, null, 2)}</pre>
        </div> : null}
      </div> : null}
    </section>
  );
}
