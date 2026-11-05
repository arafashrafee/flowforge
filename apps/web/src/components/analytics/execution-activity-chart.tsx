"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  sumBuckets,
  filterBuckets,
  toChronological,
  bucketDateLabel,
} from "@/components/analytics/activity-helpers";
import { Skeleton } from "@/components/ui/skeleton";
import { DEMO_ACTIVITY_BUCKETS } from "@/lib/fixtures/demo";
import { cn } from "@/lib/utils";

const RANGES = [7, 14, 30] as const;
type Range = (typeof RANGES)[number];

interface ChartTheme {
  success: string;
  danger: string;
  border: string;
  mutedFg: string;
  tooltipBg: string;
  tooltipFg: string;
  fontFamily: string;
}

/** Mount-flag plumbing for useSyncExternalStore (stable identities). */
const noopSubscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

function readTheme(): ChartTheme {
  const el = document.documentElement;
  const cs = getComputedStyle(el);
  return {
    success: cs.getPropertyValue("--accent").trim() || "#5b5bd6",
    danger: cs.getPropertyValue("--danger").trim() || "#c43d3d",
    border: cs.getPropertyValue("--border").trim() || "#e6e6eb",
    mutedFg: cs.getPropertyValue("--muted-foreground").trim() || "#6b6b76",
    tooltipBg: cs.getPropertyValue("--foreground").trim() || "#17171c",
    tooltipFg: cs.getPropertyValue("--background").trim() || "#fafafb",
    fontFamily: cs.fontFamily || "sans-serif",
  };
}

/**
 * Execution activity chart island (client-only canvas).
 *
 * - Stacked daily bars: success (accent) vs failed (danger)
 * - Working 7/14/30-day range selector over the demo series
 * - Renders only after mount; falls back to the accessible data table
 *   when the canvas API is unavailable (SSR/jsdom/no-canvas)
 * - All data is the synthetic fixture series, never presented as real
 */
export function ExecutionActivityChart() {
  const [range, setRange] = useState<Range>(14);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Hydration-safe mount flag (no setState-in-effect): the client snapshot is
  // always true, the server snapshot false, so first client render flips it
  // without a cascading effect-driven render.
  const mounted = useSyncExternalStore(
    noopSubscribe,
    getClientSnapshot,
    getServerSnapshot,
  );

  const buckets = toChronological(filterBuckets(DEMO_ACTIVITY_BUCKETS, range));
  const totals = sumBuckets(buckets);

  useEffect(() => {
    if (!mounted || typeof window === "undefined") return;

    const canvas = canvasRef.current;
    if (!canvas) return;

    let chart: { destroy(): void } | null = null;
    let cancelled = false;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    (async () => {
      try {
        const mod = await import("chart.js/auto");
        const Chart = mod.default;
        if (cancelled || !canvasRef.current) return;
        if (!canvasRef.current.getContext("2d")) return; // no canvas (jsdom) — a11y table remains
        const t = readTheme();

        chart = new Chart(canvasRef.current, {
          type: "bar",
          data: {
            labels: buckets.map((b) =>
              b.daysAgo === 0 ? "Today" : bucketDateLabel(b.daysAgo),
            ),
            datasets: [
              {
                label: "Successful (demo)",
                data: buckets.map((b) => b.success),
                backgroundColor: t.success,
                borderRadius: 3,
                maxBarThickness: 18,
                stack: "runs",
              },
              {
                label: "Failed (demo)",
                data: buckets.map((b) => b.failed),
                backgroundColor: t.danger,
                borderRadius: 3,
                maxBarThickness: 18,
                stack: "runs",
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: reduceMotion ? false : { duration: 250 },
            interaction: { mode: "index", intersect: false },
            plugins: {
              legend: { display: false },
              tooltip: {
                backgroundColor: t.tooltipBg,
                titleColor: t.tooltipFg,
                bodyColor: t.tooltipFg,
                borderColor: t.border,
                borderWidth: 1,
                titleFont: { family: t.fontFamily, size: 11 },
                bodyFont: { family: t.fontFamily, size: 11 },
                padding: 10,
                cornerRadius: 8,
              },
            },
            scales: {
              x: {
                stacked: true,
                grid: { display: false },
                border: { color: t.border },
                ticks: {
                  color: t.mutedFg,
                  font: { family: t.fontFamily, size: 10 },
                  maxRotation: 0,
                  autoSkip: true,
                  maxTicksLimit: range === 7 ? 7 : 10,
                },
              },
              y: {
                stacked: true,
                beginAtZero: true,
                grid: { color: t.border },
                border: { display: false },
                ticks: { color: t.mutedFg, font: { family: t.fontFamily, size: 10 } },
                title: { display: true, text: "Executions (demo)", color: t.mutedFg, font: { family: t.fontFamily, size: 10 } },
              },
            },
          },
        });
      } catch {
        // Chart.js failed to load (offline/jsdom) — accessible table still renders.
      }
    })();

    return () => {
      cancelled = true;
      chart?.destroy();
      chart = null;
    };
    // Re-create the chart when the range (or number of buckets) changes.
  }, [mounted, range, buckets]);

  return (
    <div>
      {/* Range selector */}
      <div
        role="group"
        aria-label="Select time range"
        className="mb-4 inline-flex items-center gap-1 rounded-lg border border-border bg-muted p-1"
      >
        <span className="px-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Range
        </span>
        {RANGES.map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => setRange(r)}
            aria-pressed={range === r}
            className={cn(
              "h-7 rounded-md px-3 text-xs font-medium transition-colors",
              "focus-visible:outline focus-visible:outline-ring",
              range === r
                ? "bg-card text-foreground shadow-panel"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {r}d
          </button>
        ))}
      </div>

      {/* Totals line — explicit demo framing */}
      <p className="mb-3 text-xs text-muted-foreground" aria-live="polite">
        <strong className="font-medium text-foreground">
          {fmtCount(totals.total)}
        </strong>{" "}
        executions in the synthetic {range}-day series ·{" "}
        {totals.success} succeeded · {totals.failed} failed
      </p>

      {/* Canvas mount / SSR skeleton */}
      <div className="relative h-64 w-full" aria-hidden={mounted ? undefined : true}>
        {mounted ? (
          <canvas ref={canvasRef} role="img" aria-label={`Stacked daily bar chart of demo execution activity, last ${range} days`} className="!h-full !w-full" />
        ) : (
          <Skeleton className="h-full w-full rounded-lg" />
        )}
      </div>

      {/* Color legend */}
      <div className="mt-3 flex items-center gap-4 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-sm bg-accent" />
          Successful (demo)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-sm bg-danger" />
          Failed (demo)
        </span>
      </div>

      {/* Accessible equivalent of the chart (always available) */}
      <ActivityDataTable buckets={buckets} />
    </div>
  );
}

function fmtCount(n: number): string {
  return n.toLocaleString("en-US");
}

/** Visually hidden table mirroring the chart data for screen readers. */
function ActivityDataTable({ buckets }: { buckets: typeof DEMO_ACTIVITY_BUCKETS }) {
  return (
    <table className="sr-only">
      <caption>Demo execution activity by day (synthetic fixture data)</caption>
      <thead>
        <tr>
          <th scope="col">Day</th>
          <th scope="col">Successful (demo)</th>
          <th scope="col">Failed (demo)</th>
        </tr>
      </thead>
      <tbody>
        {buckets.map((b) => (
          <tr key={b.daysAgo}>
            <td>{b.daysAgo === 0 ? "Today" : bucketDateLabel(b.daysAgo)}</td>
            <td>{b.success}</td>
            <td>{b.failed}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
