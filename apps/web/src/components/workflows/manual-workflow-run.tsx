"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { z } from "@flowforge/validation";
import { Play } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";

type Props = {
  workflowId: string;
  workflowName: string;
  actorId: string;
  workspaceId: string;
  contextCheckedAt: number;
  version: { id: string; number: number; retryUntil: number } | null;
  unavailableReason: string;
};

const uuid = z.string().uuid();
const pendingSchema = z.object({
  key: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
  retryUntil: z.number().int().positive(),
  version: z.number().int().positive(),
  queued: z.literal(true).optional(),
  body: z.object({ publishedVersionId: uuid, expectedActorId: uuid, expectedWorkspaceId: uuid }).strict(),
  contextRejectedAt: z.number().int().positive().optional(),
}).strict();
type PendingRun = z.infer<typeof pendingSchema>;
const receiptSchema = z.object({
  executionId: uuid,
  status: z.literal("QUEUED"),
  version: z.number().int().positive(),
  idempotencyExpiresAt: z.string().datetime(),
});

const CONTEXT_CHANGED = "Your account or workspace changed. Refresh the workflow before continuing.";
const UNCERTAIN = "FlowForge could not confirm whether the run was queued. Retry this request with the same key or check execution history.";
const EXPIRED = "The retry window has ended. Check execution history before starting another run.";
const buttonClass = "min-h-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

type DialogState =
  | { phase: "confirm"; scope: string; version: NonNullable<Props["version"]> }
  | { phase: "submitting"; scope: string; intent: PendingRun }
  | { phase: "retry"; scope: string; intent: PendingRun; message: string }
  | { phase: "blocked"; scope: string; message: string; refresh?: boolean; discard?: PendingRun }
  | { phase: "queued"; scope: string; intent: PendingRun };

function canRetry(intent: PendingRun) {
  return Date.now() < intent.retryUntil;
}

function subscribeToStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

function readPending(scope: string): PendingRun | null {
  const raw = sessionStorage.getItem(scope);
  return raw ? pendingSchema.parse(JSON.parse(raw)) : null;
}

function removePending(scope: string, intent: PendingRun) {
  if (readPending(scope)?.key === intent.key) sessionStorage.removeItem(scope);
}

export function ManualWorkflowRun({ workflowId, workflowName, actorId, workspaceId, contextCheckedAt, version, unavailableReason }: Props) {
  const router = useRouter();
  const scope = `flowforge:manual-run:${actorId}:${workspaceId}:${workflowId}`;
  const [state, setState] = useState<DialogState | null>(null);
  const inFlight = useRef(false);
  const contextRejection = useRef<{ key: string; checkedAt: number } | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const hasPending = useSyncExternalStore(subscribeToStorage, () => {
    try { return sessionStorage.getItem(scope) !== null; } catch { return false; }
  }, () => false);
  const contextChanged = state !== null && state.scope !== scope;
  const versionChanged = state?.phase === "confirm" && state.version.id !== version?.id;
  const blocked = contextChanged || versionChanged;
  if (blocked) {
    setState({
      phase: "blocked", scope, refresh: contextChanged,
      message: contextChanged ? CONTEXT_CHANGED : "The active version changed. Close this dialog and confirm the current version.",
    });
  }
  const submitting = state?.phase === "submitting";
  const done = !blocked && state?.phase === "queued";
  const confirm = !blocked && state?.phase === "confirm";
  const retry = !blocked && state?.phase === "retry";
  const displayedVersion = state?.phase === "confirm" ? state.version.number
    : state?.phase === "retry" || state?.phase === "submitting" ? state.intent.version : null;
  const focusResult = blocked || done || state?.phase === "blocked";

  useEffect(() => {
    if (focusResult) titleRef.current?.focus();
  }, [focusResult]);

  function openDialog() {
    try {
      const intent = readPending(scope);
      if (intent) {
        if (intent.body.expectedActorId !== actorId || intent.body.expectedWorkspaceId !== workspaceId) {
          setState({ phase: "blocked", scope, message: CONTEXT_CHANGED, refresh: true });
        } else if (intent.queued) {
          setState({ phase: "queued", scope, intent });
        } else if (!canRetry(intent)) {
          setState({ phase: "blocked", scope, message: EXPIRED, discard: intent });
        } else if (contextCheckedAt <= (intent.contextRejectedAt ?? 0) ||
          (contextRejection.current?.key === intent.key && contextCheckedAt <= contextRejection.current.checkedAt)) {
          setState({ phase: "blocked", scope, message: CONTEXT_CHANGED, refresh: true });
        } else {
          setState({ phase: "retry", scope, intent, message: UNCERTAIN });
        }
      } else if (version) {
        setState({ phase: "confirm", scope, version });
      }
    } catch {
      setState({ phase: "blocked", scope, message: "FlowForge could not read the saved run request. Check execution history." });
    }
  }

  async function submit() {
    if (inFlight.current || !state || (!confirm && !retry)) return;
    if (state.phase !== "confirm" && state.phase !== "retry") return;
    const isRetry = state.phase === "retry";
    let intent: PendingRun;
    try {
      if (state.phase === "retry") {
        intent = state.intent;
        if (!canRetry(intent)) {
          setState({ phase: "blocked", scope, message: EXPIRED, discard: intent });
          return;
        }
      } else {
        if (Date.now() >= state.version.retryUntil) {
          setState({ phase: "blocked", scope, refresh: true, message: "This workflow page has expired. Refresh it before confirming a run." });
          return;
        }
        intent = {
          key: crypto.randomUUID(),
          retryUntil: state.version.retryUntil,
          version: state.version.number,
          body: {
            publishedVersionId: state.version.id,
            expectedActorId: actorId,
            expectedWorkspaceId: workspaceId,
          },
        };
      }
      const saved = readPending(scope);
      if (JSON.stringify(saved) !== JSON.stringify(isRetry ? intent : null)) {
        openDialog();
        return;
      }
      sessionStorage.setItem(scope, JSON.stringify(intent));
    } catch {
      setState({ phase: "blocked", scope, message: "FlowForge could not save the run request. Check execution history and try again." });
      return;
    }

    inFlight.current = true;
    setState({ phase: "submitting", scope, intent });
    try {
      const response = await fetch(`/api/workflows/${encodeURIComponent(workflowId)}/executions`, {
        method: "POST",
        credentials: "same-origin",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          "content-type": "application/json",
          "idempotency-key": intent.key,
          "execution-retry-until": String(intent.retryUntil),
        },
        body: JSON.stringify(intent.body),
      });
      const body: unknown = await response.json().catch(() => null);
      if (response.status === 202) {
        const receipt = receiptSchema.parse(body);
        if (receipt.version !== intent.version) throw new Error("Unexpected version on admission receipt");
        // Retain the outcome until the original account and workspace acknowledge it.
        const queued = { ...intent, queued: true } as const;
        if (readPending(scope)?.key === intent.key) sessionStorage.setItem(scope, JSON.stringify(queued));
        setState({ phase: "queued", scope, intent: queued });
      } else if (response.status === 429) {
        const seconds = Number(response.headers.get("Retry-After"));
        const wait = Number.isInteger(seconds) && seconds > 0 ? `Wait ${seconds} seconds` : "Wait a moment";
        setState({ phase: "retry", scope, intent, message: `The workspace or account reached its run limit. ${wait} and retry this request.` });
      } else if (response.status === 409) {
        const error = z.object({ code: z.string().optional() }).safeParse(body);
        const code = error.success ? error.data.code : undefined;
        const changed = code === "EXECUTION_CONTEXT_CHANGED";
        const expired = code === "EXECUTION_RETRY_EXPIRED";
        if (!changed && !expired && code !== "EXECUTION_VERSION_CHANGED" && code !== "EXECUTION_KEY_CONFLICT") {
          throw new Error("Unrecognized execution conflict");
        }
        if (changed) {
          // Keep the request intact and require a fresh render of its original context.
          contextRejection.current = { key: intent.key, checkedAt: contextCheckedAt };
          try {
            const saved = readPending(scope);
            if (saved?.key === intent.key && !saved.queued) {
              sessionStorage.setItem(scope, JSON.stringify({ ...saved, contextRejectedAt: Math.max(saved.contextRejectedAt ?? 0, contextCheckedAt) }));
            }
          } catch {
            // The current editor still has the rejection in memory.
          }
        }
        setState({
          phase: "blocked", scope, refresh: true,
          message: changed ? CONTEXT_CHANGED
            : expired ? isRetry ? EXPIRED : "This workflow page has expired. Refresh it before confirming a run."
              : "The published version or run request changed. Check execution history and refresh the workflow.",
          discard: changed ? undefined : intent,
        });
      } else if ([400, 401, 403, 404, 413, 415, 422].includes(response.status)) {
        const accessChanged = [401, 403, 404].includes(response.status);
        setState({
          phase: "blocked", scope, refresh: true,
          message: accessChanged
            ? "Your session or access may have changed. Refresh the workflow before continuing."
            : "FlowForge could not accept this run request. Check execution history and refresh the workflow.",
          discard: accessChanged ? undefined : intent,
        });
      } else {
        throw new Error("Admission outcome unknown");
      }
    } catch {
      setState({ phase: "retry", scope, intent, message: UNCERTAIN });
    } finally {
      inFlight.current = false;
    }
  }

  const error = state?.phase === "blocked" || state?.phase === "retry" ? state.message : null;

  function discardRetry(intent: PendingRun) {
    try {
      removePending(scope, intent);
      setState(null);
    } catch {
      setState({ phase: "blocked", scope, message: "FlowForge could not clear the saved request. Check execution history." });
    }
  }

  return (
    <Dialog.Root open={state !== null} onOpenChange={(open) => {
      if (open) openDialog();
      else if (!inFlight.current) setState(null);
    }}>
      <div className="flex flex-wrap items-center gap-2">
        <Dialog.Trigger asChild>
          <Button type="button" variant="primary" className={buttonClass} disabled={!version && !hasPending && !state}>
            <Play aria-hidden />
            {version || !hasPending ? "Run workflow" : "Resume run request"}
          </Button>
        </Dialog.Trigger>
        {!version ? <p className="text-sm text-muted-foreground">{unavailableReason}</p> : null}
      </div>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content
          className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border bg-card p-5 text-card-foreground shadow-overlay sm:p-6"
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => { if (inFlight.current) event.preventDefault(); }}
        >
          <Dialog.Title ref={titleRef} tabIndex={-1} className="text-lg font-semibold">Run workflow</Dialog.Title>
          <Dialog.Description className="mt-2 text-sm break-words text-muted-foreground">
            {blocked ? "Review the current workflow context before continuing."
              : done ? `${workflowName}, version ${state.intent.version}`
                : displayedVersion !== null ? `${workflowName}, version ${displayedVersion}.`
                  : "Review the run request before continuing."}
            {confirm ? " FlowForge will queue this published version with no execution input." : null}
          </Dialog.Description>

          <div aria-live="polite" role="status">
            {submitting && !blocked ? <p className="mt-4 text-sm">Queueing workflow…</p> : null}
            {done ? <p className="mt-4 text-sm font-medium">Workflow queued.</p> : null}
          </div>
          {error ? <p role="alert" className="mt-4 text-sm text-danger">{error}</p> : null}

          <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
            {!confirm && !submitting ? (
              <Button asChild variant="outline" className={buttonClass}>
                <Link href="/executions" prefetch={false}>View execution history</Link>
              </Button>
            ) : null}
            {done ? (
              <Button type="button" variant="ghost" className={buttonClass} onClick={() => discardRetry(state.intent)}>
                Done
              </Button>
            ) : (
              <Dialog.Close asChild>
                <Button type="button" variant="ghost" className={buttonClass} aria-disabled={submitting}>
                  {confirm || submitting ? "Cancel" : "Close"}
                </Button>
              </Dialog.Close>
            )}
            {confirm || retry || (submitting && !blocked) ? (
              <Button type="button" variant="primary" className={buttonClass} aria-disabled={submitting}
                onClick={() => void submit()}>
                {submitting ? "Queueing…" : retry ? "Retry request" : "Run workflow"}
              </Button>
            ) : null}
            {!blocked && state?.phase === "blocked" && state.discard ? (
              <Button type="button" variant="outline" className={buttonClass} onClick={() => discardRetry(state.discard!)}>
                Discard retry
              </Button>
            ) : null}
            {!blocked && state?.phase === "blocked" && state.refresh ? (
              <Button type="button" variant="primary" className={buttonClass}
                onClick={() => { setState(null); router.refresh(); }}>
                Refresh workflow
              </Button>
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
