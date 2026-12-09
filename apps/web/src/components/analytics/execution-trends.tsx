import type { ExecutionAnalytics } from "@/lib/execution-analytics";
import { EXECUTION_STATUSES } from "@/lib/execution-history";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

const labels = { QUEUED: "Queued", RUNNING: "Running", COMPLETED: "Completed", FAILED: "Failed" };
const colors = { QUEUED: "bg-muted-foreground", RUNNING: "bg-accent", COMPLETED: "bg-success", FAILED: "bg-danger" };
const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });

export function ExecutionTrend({ data }: { data: ExecutionAnalytics }) {
  const peak = Math.max(1, ...data.daily.map(({ count }) => count));
  const last = data.daily.at(-1)?.day;
  return (
    <figure className="min-w-0">
      <figcaption className="mb-3 text-xs text-muted-foreground">
        Runs created per UTC day · {data.startDay} to {last} · Daily peak {data.total ? peak : 0}
      </figcaption>
      {data.total === 0 ? (
        <p className="py-4 text-sm text-muted-foreground">No executions created in this window.</p>
      ) : (
        <>
          <svg role="img" aria-label={`Daily execution creations in UTC. ${data.total} total runs. Daily peak ${peak}.`}
            viewBox={`0 0 ${data.daily.length * 10} 64`} preserveAspectRatio="none"
            className="h-28 w-full text-accent">
            <path d={`M 0 63 H ${data.daily.length * 10}`} stroke="currentColor" opacity=".25" vectorEffect="non-scaling-stroke" />
            {data.daily.map(({ day, count }, index) => {
              const height = count / peak * 62;
              return (
                <g key={day}>
                  <title>{`${day} UTC: ${count} created`}</title>
                  <rect x={index * 10} y="0" width="10" height="64" fill="transparent" />
                  <rect x={index * 10 + 1} y={63 - height} width="8" height={height} fill="currentColor" />
                </g>
              );
            })}
          </svg>
          <details className="mt-3">
            <summary className="cursor-pointer rounded text-xs underline focus-visible:outline focus-visible:outline-ring">View daily counts (UTC)</summary>
            <div className="mt-2 max-h-72 overflow-auto rounded border border-border focus-visible:outline focus-visible:outline-ring" role="region" aria-label="Scrollable daily counts" tabIndex={0}>
              <table className="w-full text-left text-xs">
                <caption className="sr-only">Execution creations by UTC day</caption>
                <thead><tr><th scope="col" className="p-2">UTC day</th><th scope="col" className="p-2">Created</th></tr></thead>
                <tbody>
                  {data.daily.map(({ day, count }) => (
                    <tr key={day} className="border-t border-border">
                      <th scope="row" className="p-2 font-normal"><time dateTime={day}>{day}</time></th>
                      <td className="p-2 tabular-nums">{count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </figure>
  );
}

export function ExecutionStatusDistribution({ data }: { data: ExecutionAnalytics }) {
  return (
    <Card>
      <CardHeader><div>
        <CardTitle>Current status distribution</CardTitle>
        <CardDescription>Current status of runs created in this window.</CardDescription>
      </div></CardHeader>
      <CardContent>
        <ul role="list" className="space-y-3 text-sm">
          {EXECUTION_STATUSES.map((status) => {
            const count = data.statuses[status];
            return (
              <li key={status}>
                <div className="flex justify-between gap-2">
                  <span>{labels[status]}</span>
                  <span className="tabular-nums">{count}</span>
                </div>
                <div aria-hidden className="mt-1 h-2 overflow-hidden rounded bg-muted">
                  <div className={`h-full ${colors[status]}`} style={{ width: 100 * count / (data.total || 1) + "%" }} />
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

export function analyticsRate(rate: number | null) {
  return rate === null ? "—" : percent.format(rate);
}
