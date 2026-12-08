"use client"

import { useCallback, useEffect, useState } from "react"

type TriggerSummary = {
  trigger: "manualTrigger" | "webhookTrigger" | "scheduleTrigger" | null
  webhook: { configured: boolean; tokenHint: string | null; rotatedAt: string | null }
  schedule: {
    nextRunAt: string
    lastRunAt: string | null
    lastOutcome: string | null
    intervalSeconds: number
  } | null
}

const buttonClass = "rounded-xl border border-border px-3 py-1.5 text-xs disabled:opacity-50"
const outcomeLabels: Record<string, string> = {
  QUEUED: "run queued",
  SKIPPED_ACTIVE_LIMIT: "skipped, workspace had 10 active runs"
}

function formatTime(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "—"
}

async function fetchTriggerSummary(workflowId: string): Promise<TriggerSummary | null> {
  try {
    const response = await fetch(`/api/workflows/${workflowId}/webhook`, { cache: "no-store" })
    return response.ok ? ((await response.json()) as TriggerSummary) : null
  } catch {
    return null
  }
}

function useTriggerSummary(workflowId: string | null) {
  const [summary, setSummary] = useState<TriggerSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const apply = useCallback((result: TriggerSummary | null) => {
    setSummary(result)
    setError(result ? null : "Trigger status is unavailable.")
  }, [])
  const refresh = useCallback(async () => {
    if (workflowId) apply(await fetchTriggerSummary(workflowId))
  }, [apply, workflowId])
  useEffect(() => {
    if (!workflowId) return
    let cancelled = false
    void fetchTriggerSummary(workflowId).then((result) => {
      if (!cancelled) apply(result)
    })
    return () => {
      cancelled = true
    }
  }, [apply, workflowId])
  return { summary, error, refresh }
}

function ActivationNotice({
  summary,
  kind
}: {
  summary: TriggerSummary | null
  kind: TriggerSummary["trigger"]
}) {
  if (!summary || summary.trigger === kind) return null
  return (
    <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs">
      The active version does not use this trigger yet. Save and publish to activate it.
    </p>
  )
}

export function WebhookTriggerPanel({
  workflowId,
  canPublish
}: {
  workflowId: string | null
  canPublish: boolean
}) {
  const { summary, error, refresh } = useTriggerSummary(workflowId)
  const [token, setToken] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  if (!workflowId) {
    return (
      <p className="text-xs text-muted-foreground">Save the workflow to get its webhook URL.</p>
    )
  }
  const endpoint = `${typeof window === "undefined" ? "" : window.location.origin}/api/hooks/workflows/${workflowId}`

  async function rotate() {
    setBusy(true)
    setActionError(null)
    try {
      const response = await fetch(`/api/workflows/${workflowId}/webhook`, { method: "POST" })
      if (!response.ok) throw new Error()
      const result = (await response.json()) as { token: string }
      setToken(result.token)
      await refresh()
    } catch {
      setActionError("Could not create a webhook token.")
    } finally {
      setBusy(false)
    }
  }

  async function revoke() {
    setBusy(true)
    setActionError(null)
    try {
      const response = await fetch(`/api/workflows/${workflowId}/webhook`, { method: "DELETE" })
      if (!response.ok) throw new Error()
      setToken(null)
      await refresh()
    } catch {
      setActionError("Could not revoke the webhook token.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="grid gap-2" aria-label="Webhook trigger">
      <span className="text-xs font-medium">Webhook URL</span>
      <code className="break-all rounded-md bg-muted px-2 py-1.5 text-[11px]">POST {endpoint}</code>
      <ActivationNotice summary={summary} kind="webhookTrigger" />
      <p className="text-xs text-muted-foreground">
        {summary?.webhook.configured
          ? `Token ending in ${summary.webhook.tokenHint}, set ${formatTime(summary.webhook.rotatedAt)}.`
          : "No token yet. Deliveries are rejected until you create one."}
      </p>
      {token ? (
        <div
          className="grid gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 p-2"
          role="status"
        >
          <span className="text-xs font-medium">
            Copy this token now. It will not be shown again.
          </span>
          <code className="break-all text-[11px]">{token}</code>
          <button
            type="button"
            className={buttonClass}
            onClick={() => void navigator.clipboard?.writeText(token)}
          >
            Copy token
          </button>
        </div>
      ) : null}
      {canPublish ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            onClick={() => void rotate()}
          >
            {summary?.webhook.configured ? "Rotate token" : "Create token"}
          </button>
          {summary?.webhook.configured ? (
            <button
              type="button"
              className={buttonClass}
              disabled={busy}
              onClick={() => void revoke()}
            >
              Revoke token
            </button>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Only admins can manage webhook tokens.</p>
      )}
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">Request format</summary>
        <p className="mt-1">
          Send <code>Authorization: Bearer &lt;token&gt;</code> and an optional flat JSON object as
          the body. Its fields become execution input for Condition nodes. Add an{" "}
          <code>Idempotency-Key</code> header to make retries safe.
        </p>
      </details>
      {error || actionError ? (
        <p className="text-xs text-destructive" role="alert">
          {actionError ?? error}
        </p>
      ) : null}
    </section>
  )
}

export function ScheduleTriggerStatus({ workflowId }: { workflowId: string | null }) {
  const { summary, error, refresh } = useTriggerSummary(workflowId)
  if (!workflowId) return null
  return (
    <section className="grid gap-1.5 text-xs" aria-label="Schedule status">
      <ActivationNotice summary={summary} kind="scheduleTrigger" />
      {summary?.schedule ? (
        <>
          <p>Next run: {formatTime(summary.schedule.nextRunAt)}</p>
          <p className="text-muted-foreground">
            Last run: {formatTime(summary.schedule.lastRunAt)}
            {summary.schedule.lastOutcome
              ? ` (${outcomeLabels[summary.schedule.lastOutcome] ?? summary.schedule.lastOutcome})`
              : ""}
          </p>
        </>
      ) : null}
      <p className="text-muted-foreground">
        The first run is one interval after publishing. Missed runs during downtime are skipped, not
        replayed.
      </p>
      <div>
        <button type="button" className={buttonClass} onClick={() => void refresh()}>
          Refresh status
        </button>
      </div>
      {error ? (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  )
}
