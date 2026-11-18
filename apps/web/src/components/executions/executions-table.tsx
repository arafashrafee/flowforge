import Link from "next/link";
import { EmptyState } from "@/components/page-bits";
import { Badge } from "@/components/ui/badge";
import { EXECUTION_STATUSES, executionTimestamp, executionDuration, executionHistoryHref, type ExecutionHistoryItem, type ExecutionHistoryQuery } from "@/lib/execution-history";

const STATUS = {
  QUEUED: { label: "Queued", variant: "neutral" },
  RUNNING: { label: "Running", variant: "warning" },
  COMPLETED: { label: "Completed", variant: "success" },
  FAILED: { label: "Failed", variant: "danger" },
} as const;

export function ExecutionsTable({ executions, query, nextHref }: {
  executions: ExecutionHistoryItem[];
  query: ExecutionHistoryQuery;
  nextHref: string | null;
}) {
  return (
    <section aria-label="Execution history">
      <form action="/executions" method="get" className="mb-4 flex flex-wrap items-center gap-3">
        <label htmlFor="execution-status" className="text-sm">Status</label>
        <select id="execution-status" name="status" defaultValue={query.status}
          className="rounded-lg border border-border bg-background px-3 py-2 text-sm">
          <option value="all">All statuses</option>
          {EXECUTION_STATUSES.map((status) => <option key={status} value={status}>{STATUS[status].label}</option>)}
        </select>
        <input type="hidden" name="limit" value={query.limit} />
        <button type="submit" className="rounded-lg border border-border px-3 py-2 text-sm focus-visible:outline focus-visible:outline-ring">Apply filter</button>
      </form>
      {executions.length === 0 ? (
        <EmptyState title="No executions found" description="Runs in this workspace will appear here. Try another status filter." />
      ) : (
        <div role="region" aria-label="Execution history table" tabIndex={0}
          className="relative overflow-x-auto rounded-xl border border-border bg-card shadow-panel focus-visible:outline focus-visible:outline-ring">
          <table className="w-full min-w-[720px] text-left text-sm">
            <caption className="sr-only">Persisted execution history, newest first. All timestamps are UTC.</caption>
            <thead><tr className="border-b border-border">
              {["Status", "Workflow / version", "Created (UTC)", "Elapsed", "Details"].map((label) => (
                <th key={label} scope="col" className="px-5 py-3 font-medium">{label}</th>
              ))}
            </tr></thead>
            <tbody>{executions.map((execution) => (
              <tr key={execution.id} className="border-b border-border hover:bg-muted/40">
                <td className="px-5 py-3"><Badge variant={STATUS[execution.status].variant}>{STATUS[execution.status].label}</Badge></td>
                <td className="px-5 py-3"><p className="font-medium">{execution.workflowName}</p><p className="text-xs text-muted-foreground">Version {execution.version}</p></td>
                <td className="px-5 py-3 tabular-nums"><time dateTime={execution.createdAt}>{executionTimestamp(execution.createdAt)}</time></td>
                <td className="px-5 py-3 tabular-nums">{executionDuration(execution.durationMs)}</td>
                <td className="px-5 py-3">
                  <details>
                    <summary className="cursor-pointer rounded focus-visible:outline focus-visible:outline-ring"
                      aria-label={`Details for ${execution.workflowName}, ${executionTimestamp(execution.createdAt)}`}>
                      Details
                    </summary>
                    <dl className="mt-2 space-y-1 text-xs text-muted-foreground">
                      <div><dt className="inline font-medium">Started: </dt><dd className="inline">{executionTimestamp(execution.startedAt)}</dd></div>
                      <div><dt className="inline font-medium">Finished: </dt><dd className="inline">{executionTimestamp(execution.finishedAt)}</dd></div>
                      {execution.resumeAt ? <div><dt className="inline font-medium">Scheduled resume: </dt><dd className="inline">{executionTimestamp(execution.resumeAt)}</dd></div> : null}
                      {execution.failureSummary ? <div><dt className="inline font-medium">Failure: </dt><dd className="inline">{execution.failureSummary}</dd></div> : null}
                    </dl>
                  </details>
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <nav aria-label="Execution history pages" className="mt-4 flex items-center justify-between text-sm">
        {query.cursor ? <Link href={executionHistoryHref(query)} prefetch={false}>Latest runs</Link> : <span />}
        {nextHref ? <Link href={nextHref} prefetch={false}>Older runs</Link> : <span />}
      </nav>
    </section>
  );
}
