import Link from "next/link";
import { ArrowRight, FileWarning, Play, Workflow } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription, CardFooter } from "@/components/ui/card";
import { DemoBadge, PageHeader } from "@/components/page-bits";
import { ExecutionStatusBadge, WorkflowStatusBadge } from "@/components/status-badges";
import { ActivityPreview } from "@/components/analytics/activity-preview";
import {
  DEMO_EXECUTIONS,
  DEMO_METRICS,
  DEMO_WORKFLOWS,
} from "@/lib/fixtures/demo";
import type { LucideIcon } from "lucide-react";

/**
 * Overview — the dashboard decision surface.
 * All data below is synthetic (see the Demo data badges); the metric cards
 * without fixtures intentionally show em-dashes instead of invented numbers.
 */
export default function OverviewPage() {
  return (
    <div>
      <PageHeader
        title="Welcome to FlowForge"
        description="Build, run, and observe workflows from one calm surface. This preview uses demo fixtures — no live backend is connected yet."
        actions={<DemoBadge />}
      />

      {/* Metrics */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {DEMO_METRICS.map((metric) => (
          <Card key={metric.id}>
            <CardContent className="pt-4">
              <p className="text-xs font-medium text-muted-foreground">
                {metric.label}
              </p>
              <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">
                {metric.value}
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {metric.context}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-5">
        {/* Workflow activity */}
        <Card className="lg:col-span-3">
          <CardHeader>
            <div>
              <CardTitle>Workflow activity</CardTitle>
              <CardDescription>Fixture workflows in mixed states.</CardDescription>
            </div>
            <DemoBadge />
          </CardHeader>
          <CardContent className="px-0 pt-2">
            <ul role="list">
              {DEMO_WORKFLOWS.map((wf) => (
                <li
                  key={wf.id}
                  className="flex items-center gap-3 border-t border-border px-5 py-3 first:border-t-0"
                >
                  <span
                    className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted"
                    aria-hidden
                  >
                    <Workflow className="size-4 text-muted-foreground" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{wf.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {wf.trigger} · {wf.steps} steps · edited {wf.updatedAt}
                    </p>
                  </div>
                  <WorkflowStatusBadge status={wf.status} />
                </li>
              ))}
            </ul>
          </CardContent>
          <CardFooter>
            <span className="text-[11px] text-muted-foreground">
              Fixture statuses are illustrative — publishing arrives with the engine.
            </span>
            <Link
              href="/workflows"
              className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
            >
              View workflows
              <ArrowRight aria-hidden className="size-3" />
            </Link>
          </CardFooter>
        </Card>

        {/* Recent executions */}
        <Card className="lg:col-span-2">
          <CardHeader>
            <div>
              <CardTitle>Recent executions</CardTitle>
              <CardDescription>Illustrative run history.</CardDescription>
            </div>
            <DemoBadge />
          </CardHeader>
          <CardContent className="px-0 pt-2">
            <ul role="list" aria-label="Recent executions (demo)">
              {DEMO_EXECUTIONS.slice(0, 4).map((ex) => (
                <li
                  key={ex.id}
                  className="flex items-center gap-3 border-t border-border px-5 py-2.5 first:border-t-0"
                >
                  <ExecutionStatusBadge status={ex.status} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium">{ex.workflowName}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {ex.at} · {ex.trigger}
                    </p>
                  </div>
                  <span className="text-[11px] tabular-nums text-muted-foreground">
                    {ex.duration}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
          <CardFooter>
            <span className="text-[11px] text-muted-foreground">
              {DEMO_EXECUTIONS.length} demo records in total
            </span>
            <Link
              href="/executions"
              className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
            >
              All executions
              <ArrowRight aria-hidden className="size-3" />
            </Link>
          </CardFooter>
        </Card>
      </div>

      {/* Analytics preview (server-rendered SVG mini chart) */}
      <div className="mt-6">
        <ActivityPreview />
      </div>

      {/* Quick access */}
      <section aria-labelledby="quick-access-heading" className="mt-8">
        <h3 id="quick-access-heading" className="mb-3 text-sm font-semibold tracking-tight">
          Quick access
        </h3>
        <div className="grid gap-4 sm:grid-cols-3">
          <QuickCard
            href="/workflows"
            icon={Workflow}
            title="Explore workflows"
            body="Browse the three fixture drafts and their step outlines."
          />
          <QuickCard
            href="/executions"
            icon={Play}
            title="See executions"
            body="A preview list illustrating what real runs will look like."
          />
          <QuickCard
            href="/settings"
            icon={FileWarning}
            title="Prepare settings"
            body="Workspace defaults you will be able to configure later."
          />
        </div>
      </section>
    </div>
  );
}

function QuickCard({
  href,
  icon: Icon,
  title,
  body,
}: {
  href: string;
  icon: LucideIcon;
  title: string;
  body: string;
}) {
  return (
    <Link
      href={href}
      className="group flex items-start gap-3 rounded-xl border border-border bg-card p-4 shadow-panel transition-colors hover:bg-muted/60"
    >
      <span
        className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground transition-colors group-hover:text-accent"
        aria-hidden
      >
        <Icon className="size-4.5" />
      </span>
      <span>
        <span className="block text-sm font-medium">{title}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{body}</span>
      </span>
    </Link>
  );
}
