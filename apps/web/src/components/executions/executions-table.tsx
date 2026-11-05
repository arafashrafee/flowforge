"use client";

import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { EmptyState } from "@/components/page-bits";
import { SortHeader } from "@/components/tables/sort-header";
import {
  makeRowComparer,
  type SortState,
} from "@/components/tables/table-sort";
import { ExecutionStatusBadge } from "@/components/status-badges";
import type { DemoExecution, DemoExecutionStatus } from "@/lib/fixtures/demo";
import { cn } from "@/lib/utils";

type ExColumn = "workflow" | "trigger" | "duration" | "at" | "status";
type StatusFilter = DemoExecutionStatus | "all";

const STATUS_FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "success", label: "Success" },
  { value: "failed", label: "Failed" },
  { value: "running", label: "Running" },
];

const COMPARERS: Record<ExColumn, (ex: DemoExecution) => string | number> = {
  workflow: (ex) => ex.workflowName,
  trigger: (ex) => ex.trigger,
  /** Running jobs (durationMs -1) get partitioned last regardless of dir. */
  duration: (ex) => ex.durationMs,
  at: (ex) => ex.atIso,
  status: (ex) => ex.status,
};

/**
 * Executions table island — status filtering, sortable columns, and
 * accessible expandable rows revealing a synthetic log-style preview.
 * One execution is expanded at a time to keep the list scannable.
 */
export function ExecutionsTable({ executions }: { executions: DemoExecution[] }) {
  const [status, setStatus] = useState<StatusFilter>("all");
  const [sort, setSort] = useState<SortState<ExColumn> | null>({
    col: "at",
    dir: "desc",
  });
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filtered = useMemo(
    () => executions.filter((ex) => status === "all" || ex.status === status),
    [executions, status],
  );

  const sorted = useMemo(() => {
    const ordered = [...filtered].sort(makeRowComparer(COMPARERS, sort));
    // Keep "running" executions at the end of the list in every view; the
    // partition preserves relative order of the concrete rows.
    const running = ordered.filter((ex) => ex.durationMs === -1);
    return running.length > 0
      ? [...ordered.filter((ex) => ex.durationMs !== -1), ...running]
      : ordered;
  }, [filtered, sort]);

  function toggleRow(id: string) {
    setExpandedId((cur) => (cur === id ? null : id));
  }

  return (
    <section aria-label="Execution history (demo)">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-1.5">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              onClick={() => setStatus(f.value)}
              aria-pressed={status === f.value}
              className={cn(
                "h-8 rounded-lg px-3 text-xs font-medium transition-colors",
                "focus-visible:outline focus-visible:outline-ring",
                status === f.value
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {sorted.length} of {executions.length} demo records
        </p>
      </div>

      {sorted.length === 0 ? (
        <EmptyState
          title="No executions match"
          description="No demo records match this status filter — clear the filter to see all fixture rows."
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-panel">
          <table className="w-full text-left text-sm sm:min-w-[720px]">
            <caption className="sr-only">
              Demo execution history — synthetic fixtures with status filter,
              sortable columns, and expandable log previews
            </caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className="w-10 px-5 py-2.5">
                  <span className="sr-only">Expand details</span>
                </th>
                <SortHeader col="status" state={sort} onChange={setSort}>
                  Status
                </SortHeader>
                <SortHeader col="workflow" state={sort} onChange={setSort}>
                  Workflow
                </SortHeader>
                <SortHeader col="trigger" state={sort} onChange={setSort} className="hidden sm:table-cell">
                  Trigger
                </SortHeader>
                <SortHeader col="duration" state={sort} onChange={setSort} align="end">
                  Duration
                </SortHeader>
                <SortHeader col="at" state={sort} onChange={setSort} align="end">
                  At
                </SortHeader>
              </tr>
            </thead>
            <tbody>
              {sorted.map((ex) => {
                const expanded = expandedId === ex.id;
                return (
                  <ExRow
                    key={ex.id}
                    execution={ex}
                    expanded={expanded}
                    onToggle={() => toggleRow(ex.id)}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ExRow({
  execution,
  expanded,
  onToggle,
}: {
  execution: DemoExecution;
  expanded: boolean;
  onToggle: () => void;
}) {
  const detailsId = `exec-details-${execution.id}`;
  const Chevron = expanded ? ChevronDown : ChevronRight;

  return (
    <>
      <tr
        className={cn(
          "border-b border-border transition-colors hover:bg-muted/40",
          expanded && "bg-muted/30",
        )}
      >
        <td className="px-5 py-2">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-controls={detailsId}
            aria-label={`${expanded ? "Hide" : "Show"} log preview for ${execution.workflowName} (${execution.at})`}
            className={cn(
              "flex size-7 items-center justify-center rounded-lg text-muted-foreground",
              "transition-colors hover:bg-muted hover:text-foreground",
              "focus-visible:outline focus-visible:outline-ring",
            )}
          >
            <Chevron aria-hidden className="size-4" />
          </button>
        </td>
        <td className="px-5 py-3">
          <ExecutionStatusBadge status={execution.status} />
        </td>
        <td className="px-5 py-3">
          <p className="font-medium">{execution.workflowName}</p>
          <p className="text-[11px] text-muted-foreground">
            {execution.wfRef}
          </p>
        </td>
        <td className="hidden px-5 py-3 text-muted-foreground sm:table-cell">
          {execution.trigger}
        </td>
        <td className="px-5 py-3 text-right tabular-nums text-muted-foreground">
          {execution.duration}
        </td>
        <td className="px-5 py-3 text-right tabular-nums text-muted-foreground">
          {execution.at}
        </td>
      </tr>

      {expanded && (
        <tr>
          <td colSpan={6} className="border-b border-border bg-muted/20 px-12 py-4">
            <div
              id={detailsId}
              role="region"
              aria-label={`Log preview for ${execution.workflowName}`}
              className="rounded-lg border border-border bg-background/60 p-3"
            >
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Log preview · synthetic fixture
              </p>
              <pre className="max-h-60 overflow-auto whitespace-pre-wrap text-[11px] leading-5 font-mono text-foreground/90">
                {execution.logs.join("\n")}
              </pre>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
