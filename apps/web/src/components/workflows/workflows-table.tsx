"use client";

import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/page-bits";
import { SortHeader } from "@/components/tables/sort-header";
import {
  makeRowComparer,
  type SortState,
} from "@/components/tables/table-sort";
import { WorkflowStatusBadge } from "@/components/status-badges";
import type { DemoWorkflow, DemoWorkflowStatus } from "@/lib/fixtures/demo";
import { cn } from "@/lib/utils";

type WFColumn = "name" | "trigger" | "steps" | "updatedAt" | "status";
type StatusFilter = DemoWorkflowStatus | "all";

const STATUS_FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "draft", label: "Draft" },
  { value: "published", label: "Published" },
  { value: "paused", label: "Paused" },
];

const COMPARERS = {
  name: (wf: DemoWorkflow) => wf.name,
  trigger: (wf: DemoWorkflow) => wf.trigger,
  steps: (wf: DemoWorkflow) => wf.steps,
  updatedAt: (wf: DemoWorkflow) => wf.updatedAtIso,
  status: (wf: DemoWorkflow) => wf.status,
} as const satisfies Record<WFColumn, (wf: DemoWorkflow) => string | number>;

/**
 * Workflows table island — client-side search, status filter, and column
 * sorting over the demo fixtures. All data remains synthetic.
 */
export function WorkflowsTable({ workflows }: { workflows: DemoWorkflow[] }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [sort, setSort] = useState<SortState<WFColumn> | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return workflows.filter((wf) => {
      if (status !== "all" && wf.status !== status) return false;
      if (!q) return true;
      return (
        wf.name.toLowerCase().includes(q) ||
        wf.description.toLowerCase().includes(q)
      );
    });
  }, [workflows, query, status]);

  const sorted = useMemo(
    () => [...filtered].sort(makeRowComparer(COMPARERS, sort)),
    [filtered, sort],
  );

  return (
    <section aria-label="Workflow list (demo)">
      {/* Toolbar: search + status chips */}
      <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative sm:w-72 sm:max-w-xs">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name or description…"
            aria-label="Search workflows"
            className="pl-8"
          />
        </div>

        <div
          role="group"
          aria-label="Filter by status"
          className="flex flex-wrap items-center gap-1.5"
        >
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
      </div>

      {/* Live region announces result changes for screen readers */}
      <p aria-live="polite" className="sr-only">
        {sorted.length === 0
          ? "No workflows match the current filters"
          : `${sorted.length} workflow${sorted.length === 1 ? "" : "s"} shown`}
      </p>

      {sorted.length === 0 ? (
        <EmptyState
          title="No workflows match"
          description="Nothing in the demo fixtures matches this search or filter. Adjust the query or clear the status filter."
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-panel">
          <table className="w-full text-left text-sm sm:min-w-[680px]">
            <caption className="sr-only">
              Demo workflows — synthetic fixtures with client-side search,
              status filter, and sortable columns
            </caption>
            <thead>
              <tr className="border-b border-border">
                <SortHeader col="name" state={sort} onChange={setSort}>
                  Name
                </SortHeader>
                <SortHeader
                  col="trigger"
                  state={sort}
                  onChange={setSort}
                  className="hidden sm:table-cell"
                >
                  Trigger
                </SortHeader>
                <SortHeader
                  col="steps"
                  state={sort}
                  onChange={setSort}
                  className="hidden md:table-cell"
                >
                  Steps
                </SortHeader>
                <SortHeader
                  col="updatedAt"
                  state={sort}
                  onChange={setSort}
                  className="hidden lg:table-cell"
                >
                  Updated
                </SortHeader>
                <SortHeader col="status" state={sort} onChange={setSort} align="end">
                  Status
                </SortHeader>
              </tr>
            </thead>
            <tbody>
              {sorted.map((wf) => (
                <tr
                  key={wf.id}
                  className="border-b border-border last:border-b-0 transition-colors hover:bg-muted/40"
                >
                  <td className="px-5 py-3">
                    <p className="font-medium">{wf.name}</p>
                    <p className="mt-0.5 max-w-md truncate text-xs text-muted-foreground">
                      {wf.description}
                    </p>
                  </td>
                  <td className="hidden px-5 py-3 text-muted-foreground sm:table-cell">
                    {wf.trigger}
                  </td>
                  <td className="hidden px-5 py-3 tabular-nums text-muted-foreground md:table-cell">
                    {wf.steps}
                  </td>
                  <td className="hidden px-5 py-3 text-muted-foreground lg:table-cell">
                    {wf.updatedAt}
                  </td>
                  <td className="px-5 py-3 text-right">
                    <WorkflowStatusBadge status={wf.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-3 text-[11px] text-muted-foreground">
        Interactions operate on the synthetic fixture set only.
      </p>
    </section>
  );
}
