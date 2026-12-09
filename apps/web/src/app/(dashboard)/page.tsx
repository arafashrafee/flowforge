import Link from "next/link";
import { Suspense } from "react";
import { ArrowRight, FileWarning, Play, Workflow } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription, CardFooter } from "@/components/ui/card";
import { PageHeader } from "@/components/page-bits";
import { ActivityPreview } from "@/components/analytics/activity-preview";
import { Badge } from "@/components/ui/badge";
import { EXECUTION_STATUSES, executionTimestamp, executionDuration } from "@/lib/execution-history";
import { requireOrganizationPermission } from "@/lib/server/authorization";
import { readDashboardOverview } from "@/lib/server/repositories/dashboard-overview";
import { listRecentWorkflowsForOrganization } from "@/lib/server/repositories/workflows";
import type { LucideIcon } from "lucide-react";

export const instant = false;

const STATUS = {
  QUEUED: { label: "Queued", variant: "neutral" },
  RUNNING: { label: "Running", variant: "warning" },
  COMPLETED: { label: "Completed", variant: "success" },
  FAILED: { label: "Failed", variant: "danger" },
} as const;

const formatRate = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });

export default async function OverviewPage() {
  const { organizationId } = await requireOrganizationPermission("workflow:read");
  let overview;
  let recentWorkflows;
  try {
    [overview, recentWorkflows] = await Promise.all([
      readDashboardOverview(organizationId),
      listRecentWorkflowsForOrganization(organizationId),
    ]);
  } catch {
    return (
      <div>
        <PageHeader title="Welcome to FlowForge" />
        <Card><CardContent>
          <p role="alert">Dashboard metrics are temporarily unavailable. Try again.</p>
          <Link href="/" prefetch={false} className="mt-3 inline-block text-sm underline">Try again</Link>
        </CardContent></Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Welcome to FlowForge"
        description="Workflow and execution metrics for your current workspace."
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Workflows" value={overview.workflowCount} context="All workflows in this workspace" />
        <MetricCard label="Executions" value={overview.executionCount} context="All recorded runs in this workspace" />
        <MetricCard
          label="Success rate"
          value={overview.successRate === null ? "—" : formatRate.format(overview.successRate)}
          context={overview.successRate === null ? "No completed or failed runs yet" : "Completed ÷ (completed + failed)"}
        />
        <Card>
          <CardContent>
            <CardTitle>Execution status</CardTitle>
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
              {EXECUTION_STATUSES.map((status) => (
                <div key={status}>
                  <dt className="text-muted-foreground">{STATUS[status].label}</dt>
                  <dd className="font-medium tabular-nums">{overview.counts[status]}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-5">
        {/* Recently updated workflows */}
        <Card className="lg:col-span-3">
          <CardHeader>
            <div>
              <CardTitle>Workflows</CardTitle>
              <CardDescription>Recently updated workflows in this workspace.</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="px-0 pt-2">
            {recentWorkflows.length === 0 ? (
              <p className="px-5 py-2 text-sm text-muted-foreground">
                No workflows yet.{" "}
                <Link href="/workflows/new" className="font-medium text-accent hover:underline">Create your first workflow</Link>.
              </p>
            ) : (
              <ul aria-label="Recently updated workflows">
                {recentWorkflows.map((workflow) => (
                  <li key={workflow.id} className="flex items-center gap-3 border-t border-border px-5 py-3 first:border-t-0">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted" aria-hidden>
                      <Workflow className="size-4 text-muted-foreground" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <Link href={`/workflows/${workflow.id}/edit`} className="block truncate text-sm font-medium hover:underline">
                        {workflow.name}
                      </Link>
                      <p className="truncate text-xs text-muted-foreground">
                        Updated <time dateTime={workflow.updatedAt.toISOString()}>{executionTimestamp(workflow.updatedAt.toISOString())}</time>
                      </p>
                    </div>
                    {workflow.activeVersionId
                      ? <Badge variant="success">Published</Badge>
                      : <Badge variant="neutral">Draft</Badge>}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
          <CardFooter>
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
              <CardDescription>Latest recorded runs in this workspace.</CardDescription>
            </div>
          </CardHeader>
          <CardContent className="px-0 pt-2">
            {overview.recentExecutions.length === 0 ? (
              <p className="px-5 py-2 text-sm text-muted-foreground">No executions recorded in this workspace.</p>
            ) : (
              <ul aria-label="Recent executions">
                {overview.recentExecutions.map((execution) => {
                  const { label, variant } = STATUS[execution.status];
                  return (
                    <li key={execution.id} className="flex flex-wrap items-start gap-2 border-t border-border px-5 py-2.5 first:border-t-0">
                      <Badge variant={variant}>{label}</Badge>
                      <div className="min-w-0 flex-1 basis-32">
                        <p className="text-xs font-medium [overflow-wrap:anywhere]">{execution.workflowName}</p>
                        <p className="text-[11px] text-muted-foreground">
                          Version {execution.version} · <time dateTime={execution.createdAt}>{executionTimestamp(execution.createdAt)}</time>
                        </p>
                      </div>
                      <span className="text-[11px] tabular-nums text-muted-foreground">{executionDuration(execution.durationMs)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
          <CardFooter>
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

      <div className="mt-6">
        <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">Loading execution activity…</p>}>
          <ActivityPreview organizationId={organizationId} />
        </Suspense>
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
            body="View workflows in your workspace."
          />
          <QuickCard
            href="/executions"
            icon={Play}
            title="See executions"
            body="Filter and browse persisted run history."
          />
          <QuickCard
            href="/settings"
            icon={FileWarning}
            title="Workspace settings"
            body="Manage your account and workspace."
          />
        </div>
      </section>
    </div>
  );
}

function MetricCard({ label, value, context }: { label: string; value: string | number; context: string }) {
  return (
    <Card>
      <CardContent>
        <CardTitle className="text-xs text-muted-foreground">{label}</CardTitle>
        <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
        <p className="mt-1 text-[11px] text-muted-foreground">{context}</p>
      </CardContent>
    </Card>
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
