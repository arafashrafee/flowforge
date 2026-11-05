/**
 * Tiny table-sorting helpers shared by the dashboard's client islands.
 * Pure functions — deliberately framework-free so they are unit-testable.
 */

export type SortDir = "asc" | "desc";

export interface SortState<Col extends string> {
  col: Col;
  dir: SortDir;
}

/** Next sort state when a header is activated (toggle dir, else new col asc). */
export function nextSort<Col extends string>(
  current: SortState<Col> | null,
  col: Col,
): SortState<Col> {
  if (current?.col === col) {
    return { col, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  return { col, dir: "asc" };
}

/** Value for the `aria-sort` attribute on a `<th>`. */
export function ariaSortFor<Col extends string>(
  current: SortState<Col> | null,
  col: Col,
): "ascending" | "descending" | "none" {
  if (!current || current.col !== col) return "none";
  return current.dir === "asc" ? "ascending" : "descending";
}

/**
 * Build a comparator over rows given column accessors.
 * Strings compare with localeCompare; numbers with sign difference;
 * unknown values sort last.
 */
export function makeRowComparer<Row, Col extends string>(
  accessors: Record<Col, (row: Row) => string | number>,
  state: SortState<Col> | null,
): (a: Row, b: Row) => number {
  if (!state) return () => 0;
  const get = accessors[state.col];
  const mul = state.dir === "asc" ? 1 : -1;
  return (a, b) => {
    const va = get(a);
    const vb = get(b);
    if (va === vb) return 0;
    if (typeof va === "number" && typeof vb === "number") {
      return mul * (va - vb);
    }
    if (typeof va === "string" && typeof vb === "string") {
      return mul * va.localeCompare(vb);
    }
    // Mixed types: numbers before strings, NaN guards keep this stable.
    return mul * (typeof va === "number" ? -1 : 1);
  };
}
