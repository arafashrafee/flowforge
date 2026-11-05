import { describe, it, expect } from "vitest";
import {
  nextSort,
  ariaSortFor,
  makeRowComparer,
  type SortState,
} from "@/components/tables/table-sort";
import {
  sumBuckets,
  filterBuckets,
  toChronological,
  bucketDateLabel,
} from "@/components/analytics/activity-helpers";
import { DEMO_ACTIVITY_BUCKETS } from "@/lib/fixtures/demo";

describe("table-sort helpers", () => {
  it("starts ascending on a new column and toggles on repeat clicks", () => {
    type C = "a" | "b";
    let state: SortState<C> | null = null;
    expect(nextSort(state, "a")).toEqual({ col: "a", dir: "asc" });
    state = nextSort(state, "a");
    expect(state).toEqual({ col: "a", dir: "asc" });
    state = nextSort(state, "a");
    expect(state).toEqual({ col: "a", dir: "desc" });
    state = nextSort(state, "a");
    expect(state).toEqual({ col: "a", dir: "asc" });
    state = nextSort(state, "b");
    expect(state).toEqual({ col: "b", dir: "asc" });
  });

  it("maps sort state to aria-sort values", () => {
    expect(ariaSortFor(null, "col")).toBe("none");
    expect(ariaSortFor({ col: "col", dir: "asc" }, "col")).toBe("ascending");
    expect(ariaSortFor({ col: "col", dir: "desc" }, "col")).toBe("descending");
    expect(ariaSortFor({ col: "other", dir: "asc" }, "col")).toBe("none");
  });

  it("compares numbers ascending and descending", () => {
    const rows = [{ n: 3 }, { n: 1 }, { n: 2 }];
    const cmp = (dir: "asc" | "desc") =>
      makeRowComparer<{ n: number }, "n">({ n: (r) => r.n }, { col: "n", dir });
    expect([...rows].sort(cmp("asc")).map((r) => r.n)).toEqual([1, 2, 3]);
    expect([...rows].sort(cmp("desc")).map((r) => r.n)).toEqual([3, 2, 1]);
  });

  it("compares strings with locale-aware ordering", () => {
    const rows = [{ s: "b" }, { s: "a" }, { s: "c" }];
    const cmp = makeRowComparer<{ s: string }, "s">({ s: (r) => r.s }, { col: "s", dir: "asc" });
    expect([...rows].sort(cmp).map((r) => r.s)).toEqual(["a", "b", "c"]);
  });

  it("is a no-op without sort state (stable passthrough)", () => {
    const rows = [{ x: 1 }, { x: 2 }, { x: 3 }];
    expect([...rows].sort(makeRowComparer({ x: (r: { x: number }) => r.x }, null))).toEqual(rows);
  });
});

describe("activity helpers (analytics)", () => {
  it("sums success/failed/total over the fixture buckets", () => {
    const totals = sumBuckets(DEMO_ACTIVITY_BUCKETS);
    expect(totals.days).toBe(30);
    expect(totals.total).toBe(totals.success + totals.failed);
    // Deterministic fixture values — the known spike accounts for failing runs.
    expect(totals.failed).toBeGreaterThan(0);
  });

  it("slices the series for the 7d/14d/30d ranges", () => {
    expect(filterBuckets(DEMO_ACTIVITY_BUCKETS, 7).length).toBe(7);
    expect(filterBuckets(DEMO_ACTIVITY_BUCKETS, 14)[0]?.daysAgo).toBe(0);
    expect(filterBuckets(DEMO_ACTIVITY_BUCKETS, 30).length).toBe(30);
    expect(filterBuckets(DEMO_ACTIVITY_BUCKETS, 0)).toEqual([]);
  });

  it("reverses display order so charts read oldest→newest (ending at Today)", () => {
    const chrono = toChronological(filterBuckets(DEMO_ACTIVITY_BUCKETS, 7));
    expect(chrono[chrono.length - 1]?.daysAgo).toBe(0);
    expect(chrono[0]?.daysAgo).toBe(6);
    // Original fixtures stay untouched (newest-first storage).
    expect(DEMO_ACTIVITY_BUCKETS[0]?.daysAgo).toBe(0);
  });

  it("formats bucket dates relative to today", () => {
    const now = new Date("2026-11-05T12:00:00Z");
    expect(bucketDateLabel(0, now)).toBe("Nov 5");
    expect(bucketDateLabel(1, now)).toBe("Nov 4");
  });
});
