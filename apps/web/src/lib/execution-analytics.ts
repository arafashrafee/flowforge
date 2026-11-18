import type { ExecutionHistoryStatus } from "./execution-history";

export const ANALYTICS_WINDOWS = [7, 30, 90] as const;
export type AnalyticsDays = typeof ANALYTICS_WINDOWS[number];
export type ExecutionAnalytics = {
  startDay: string;
  endDay: string;
  daily: { day: string; count: number }[];
  statuses: Record<ExecutionHistoryStatus, number>;
  total: number;
  successRate: number | null;
};

const DAY_MS = 86_400_000;

export function analyticsWindow(days: AnalyticsDays, now: Date) {
  if (!ANALYTICS_WINDOWS.includes(days)) throw new RangeError("Invalid analytics window");
  const today = new Date(now);
  today.setUTCHours(0, 0, 0, 0);
  const dayAt = (offset: number) => new Date(today.getTime() + offset * DAY_MS).toISOString().slice(0, 10);
  return {
    startDay: dayAt(1 - days),
    endDay: dayAt(1),
    daily: Array.from({ length: days }, (_, index) => ({ day: dayAt(index + 1 - days), count: 0 })),
  };
}
