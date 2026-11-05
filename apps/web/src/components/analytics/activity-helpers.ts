import type { DemoActivityBucket } from "@/lib/fixtures/demo";
import { DEMO_TODAY } from "@/lib/fixtures/demo";

/**
 * Pure analytics helpers over the demo activity buckets.
 * Framework-free on purpose so they can be unit-tested without a canvas.
 */

export interface BucketTotals {
  days: number;
  success: number;
  failed: number;
  total: number;
}

export function sumBuckets(buckets: DemoActivityBucket[]): BucketTotals {
  let success = 0;
  let failed = 0;
  for (const b of buckets) {
    success += b.success;
    failed += b.failed;
  }
  return { days: buckets.length, success, failed, total: success + failed };
}

/** Slice a 30-day series down to the requested range (7/14/30). */
export function filterBuckets(
  buckets: DemoActivityBucket[],
  days: number,
): DemoActivityBucket[] {
  if (buckets.length === 0) return buckets;
  // Buckets are ordered newest→oldest (daysAgo 0..n); slice keeps that order.
  return buckets.slice(0, Math.max(0, Math.min(days, buckets.length)));
}

/**
 * Oldest→newest ordering for display, so charts and tables read
 * chronologically left-to-right / top-to-bottom (ending at "Today").
 * Fixtures remain stored newest-first.
 */
export function toChronological(
  buckets: DemoActivityBucket[],
): DemoActivityBucket[] {
  return [...buckets].reverse();
}

/** Calendar dates for `daysAgo` back from the demo anchor, e.g. "Nov 30". */
export function bucketDateLabel(
  daysAgo: number,
  now: Date = DEMO_TODAY,
): string {
  const d = new Date(now);
  d.setDate(d.getDate() - daysAgo);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
