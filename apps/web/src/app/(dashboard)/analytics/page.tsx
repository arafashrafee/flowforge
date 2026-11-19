import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/page-bits";
import { analyticsRate, ExecutionStatusDistribution, ExecutionTrend } from "@/components/analytics/execution-trends";
import { ANALYTICS_WINDOWS, type AnalyticsDays } from "@/lib/execution-analytics";
import { requireOrganizationPermission } from "@/lib/server/authorization";
import { readExecutionAnalytics } from "@/lib/server/repositories/execution-analytics";

export const metadata = { title: "Analytics" };
export const instant = false;

export default async function AnalyticsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { organizationId } = await requireOrganizationPermission("workflow:read");
  const { days } = await searchParams;
  const selected = ANALYTICS_WINDOWS.find((value) => String(value) === (days ?? "30"));
  let data;
  if (selected) {
    try {
      data = await readExecutionAnalytics(organizationId, selected);
    } catch {
      // Database failures render a generic retry state.
    }
  }

  return (
    <div>
      <PageHeader title="Analytics" description="Execution trends for your current workspace." />
      <RangePicker selected={selected} />
      <p className="mb-4 text-xs text-muted-foreground">Calendar days in UTC, including today. The window ends at the next UTC midnight.</p>
      {!data ? (
        <Card><CardContent>
          <p role="alert">{selected ? "Execution analytics are temporarily unavailable." : "Choose a valid date range."}</p>
          {selected && <Link href={`/analytics?days=${selected}`} prefetch={false} className="mt-3 inline-block text-sm underline">Try again</Link>}
        </CardContent></Card>
      ) : (
        <>
          <div className="mb-4 grid gap-4 sm:grid-cols-2">
            <Card><CardContent>
              <CardTitle>Executions created</CardTitle>
              <p className="mt-2 text-2xl font-semibold tabular-nums">{data.total}</p>
            </CardContent></Card>
            <Card><CardContent>
              <CardTitle>Terminal success rate</CardTitle>
              <p className="mt-2 text-2xl font-semibold tabular-nums">{analyticsRate(data.successRate)}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {data.successRate === null ? "No completed or failed runs in this cohort." : "Completed ÷ (completed + failed) for runs created in this window."}
              </p>
            </CardContent></Card>
          </div>
          <div className="grid gap-4 xl:grid-cols-3">
            <Card className="min-w-0 xl:col-span-2">
              <CardHeader><div>
                <CardTitle>Daily execution creations</CardTitle>
                <CardDescription>Grouped by the day each run was created.</CardDescription>
              </div></CardHeader>
              <CardContent><ExecutionTrend data={data} /></CardContent>
            </Card>
            <ExecutionStatusDistribution data={data} />
          </div>
        </>
      )}
    </div>
  );
}

function RangePicker({ selected }: { selected: AnalyticsDays | undefined }) {
  return (
    <nav aria-label="Date range" className="mb-2 flex flex-wrap gap-2">
      {ANALYTICS_WINDOWS.map((days) => (
        <Link key={days} href={`/analytics?days=${days}`} prefetch={false}
          aria-current={selected === days ? "page" : undefined}
          className={`rounded-md border border-border px-3 py-2 text-sm focus-visible:outline focus-visible:outline-ring ${selected === days ? "bg-muted font-semibold" : "hover:bg-muted/60"}`}>
          Last {days} days
        </Link>
      ))}
    </nav>
  );
}
