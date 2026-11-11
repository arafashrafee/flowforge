"use client";

import { useRef, useState } from "react";
import type { WorkflowDraftContent } from "@/lib/workflows/draft-schema";

type Version = {
  version: number;
  publishedAt: string;
  user: { name: string | null; email: string } | null;
};

type Props = {
  workflowId: string;
  revision: number | null;
  blockedReason: string | null;
  canPublish: boolean;
  onConflict: (currentRevision?: number) => void;
};

const buttonClass = "rounded-xl border border-border px-3 py-2 text-sm disabled:opacity-50";

export function WorkflowPublishing({ workflowId, revision, blockedReason, canPublish, onConflict }: Props) {
  const [publishing, setPublishing] = useState(false);
  const publishLock = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<{ version: number; content: WorkflowDraftContent } | null>(null);
  const requestId = useRef(0);

  async function loadHistory() {
    const request = ++requestId.current;
    setLoading(true);
    setHistoryError(null);
    setSnapshot(null);
    try {
      const response = await fetch(`/api/workflows/${workflowId}/versions`);
      if (!response.ok) throw new Error("Could not load version history. Try again.");
      const result = await response.json() as { versions: Version[] };
      if (request === requestId.current) setVersions(result.versions);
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
            <span className="text-xs text-muted-foreground">{new Date(version.publishedAt).toLocaleString()} · {version.user?.name ?? version.user?.email ?? "Unknown publisher"}</span>
          </li>)}
        </ul>
        {snapshot ? <div className="min-w-0">
          <h3 className="font-medium">Version {snapshot.version} — read-only snapshot</h3>
          <p className="text-xs text-muted-foreground">Viewing this snapshot does not change your draft.</p>
          <pre aria-label={`Version ${snapshot.version} snapshot`} className="mt-2 max-h-80 overflow-auto rounded-xl bg-muted p-3 text-xs">{JSON.stringify(snapshot.content, null, 2)}</pre>
        </div> : null}
      </div> : null}
    </section>
  );
}
