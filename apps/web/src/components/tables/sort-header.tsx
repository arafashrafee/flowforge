"use client";

import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import {
  ariaSortFor,
  nextSort,
  type SortDir,
  type SortState,
} from "@/components/tables/table-sort";
import { cn } from "@/lib/utils";

export interface SortHeaderProps<Col extends string> {
  /** Column id from the table's sort state. */
  col: Col;
  state: SortState<Col> | null;
  onChange: (next: SortState<Col>) => void;
  children: React.ReactNode;
  className?: string;
  align?: "start" | "end";
}

/**
 * Accessible sortable `<th>`: real button with `aria-sort` on the header cell.
 * Mobile-friendly (touch target 40px) and consistent with token styles.
 */
export function SortHeader<Col extends string>({
  col,
  state,
  onChange,
  children,
  className,
  align = "start",
}: SortHeaderProps<Col>) {
  const active = state?.col === col;
  const Icon = active ? (state.dir === "asc" ? ArrowUp : ArrowDown) : ChevronsUpDown;

  return (
    <th
      scope="col"
      aria-sort={ariaSortFor(state, col)}
      className={cn(
        "whitespace-nowrap px-5 py-2.5 font-medium",
        "text-[11px] uppercase tracking-wide text-muted-foreground",
        align === "end" && "text-right",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => onChange(nextSort(state, col))}
        className={cn(
          "-mx-1.5 inline-flex h-9 w-full items-center gap-1 rounded-lg px-1.5",
          "transition-colors hover:bg-muted/70 hover:text-foreground",
          "focus-visible:outline focus-visible:outline-ring",
          align === "end" && "justify-end",
          active && "text-foreground",
        )}
        aria-label={`Sort by ${children}`}
      >
        <span>{children}</span>
        <Icon
          aria-hidden
          className={cn("size-3 opacity-70", active && "opacity-100")}
        />
      </button>
    </th>
  );
}

export type { SortDir };
