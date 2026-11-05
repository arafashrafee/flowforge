import Link from "next/link";
import { ArrowRight } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  sumBuckets,
  filterBuckets,
  toChronological,
  bucketDateLabel,
} from "@/components/analytics/activity-helpers";
import { DEMO_ACTIVITY_BUCKETS } from "@/lib/fixtures/demo";

/**
 * Server-rendered analytics preview for the Overview page.
 * Pure SVG mini-bars from the demo fixtures — zero JS, zero chart deps.
 * Full interactive chart lives at /analytics.
 */
export function ActivityPreview() {
  const buckets = toChronological(filterBuckets(DEMO_ACTIVITY_BUCKETS, 14));
  const totals = sumBuckets(buckets);
  const peak = Math.max(1, ...buckets.map((b) => b.success + b.failed));

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Execution activity</CardTitle>
          <CardDescription>
            Synthetic 14-day series — live analytics arrive with the engine.
          </CardDescription>
        </div>
        <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          Demo data
        </span>
      </CardHeader>
      <CardContent>
        {/* Mini stacked bars, server-rendered SVG */}
        <svg
          role="img"
          aria-label={`Demo activity, last 14 days: ${totals.total} executions, ${totals.success} successful (synthetic data)`}
          viewBox={`0 0 ${buckets.length * 14} 64`}
          className="h-16 w-full"
          preserveAspectRatio="none"
        >
          {buckets.map((b, i) => {
            const total = b.success + b.failed;
            const hTotal = Math.round((total / peak) * 56);
            const hSuccess = Math.round((b.success / (total || 1)) * hTotal);
            const hFail = hTotal - hSuccess;
            return (
              <g key={b.daysAgo}>
                <rect
                  x={i * 14 + 2}
                  y={62 - hSuccess}
                  width={10}
                  height={hSuccess}
                  rx={2}
                  fill="var(--accent)"
                  opacity={b.success ? 0.9 : 0.2}
                />
                {hFail > 0 && (
                  <rect
                    x={i * 14 + 2}
                    y={62 - hSuccess - hFail}
                    width={10}
                    height={hFail}
                    rx={2}
                    fill="var(--danger)"
                    opacity={0.8}
                  />
                )}
              </g>
            );
          })}
        </svg>

        <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-xs">
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">Executions</dt>
            <dd className="font-medium tabular-nums">{totals.total}</dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">Succeeded</dt>
            <dd className="font-medium tabular-nums text-success">{totals.success}</dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">Failed</dt>
            <dd className="font-medium tabular-nums text-danger">{totals.failed}</dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">Window</dt>
            <dd className="font-medium">
              {bucketDateLabel(13)} – Today
            </dd>
          </div>
        </dl>
      </CardContent>
      <CardFooter>
        <span className="text-xs text-muted-foreground">
          Fixtures with an illustrative weekly rhythm.
        </span>
        <Link
          href="/analytics"
          className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
        >
          Open analytics
          <ArrowRight aria-hidden className="size-3" />
        </Link>
      </CardFooter>
    </Card>
  );
}
