import { Info } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DemoBadge, EmptyState, PageHeader } from "@/components/page-bits";
import { ExecutionActivityChart } from "@/components/analytics/execution-activity-chart";
import { DEMO_ACTIVITY_BUCKETS } from "@/lib/fixtures/demo";

export const metadata = { title: "Analytics" };

export default function AnalyticsPage() {
  return (
    <div>
      <PageHeader
        title="Analytics"
        description="Execution volume and health over time. The chart below renders the synthetic fixture series — no collector is connected yet."
        actions={<DemoBadge />}
      />

      {/* Honest availability notice */}
      <div className="mb-4 flex items-start gap-3 rounded-xl border border-border bg-muted/60 px-4 py-3">
        <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <p className="text-xs leading-5 text-muted-foreground">
          Live analytics are unavailable until the execution engine reports
          real runs (Phase 3+). Everything on this page visualizes the
          deterministic demo series from <code className="rounded bg-muted px-1 py-0.5 text-[11px]">src/lib/fixtures/demo.ts</code>
          {" "}— treat it as a UI preview, not production data.
        </p>
      </div>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Execution activity (demo)</CardTitle>
            <CardDescription>
              Daily stacked bars — successful vs failed executions.
            </CardDescription>
          </div>
          <DemoBadge />
        </CardHeader>
        <CardContent className="pt-4">
          {DEMO_ACTIVITY_BUCKETS.length === 0 ? (
            <EmptyState
              title="No activity data available"
              description="When real executions exist, daily totals render here. The demo series template is empty in this build."
            />
          ) : (
            <ExecutionActivityChart />
          )}
        </CardContent>
        <CardFooter>
          <span className="text-[11px] text-muted-foreground">
            Chart renders client-side; an accessible data table mirrors the
            series for screen readers.
          </span>
        </CardFooter>
      </Card>
    </div>
  );
}
