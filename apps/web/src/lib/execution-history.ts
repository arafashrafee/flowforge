import { z } from "@flowforge/validation";

export const EXECUTION_STATUSES = ["QUEUED", "RUNNING", "COMPLETED", "FAILED"] as const;

export type ExecutionHistoryStatus = typeof EXECUTION_STATUSES[number];

export const executionHistoryQuerySchema = z.object({
  status: z.enum(["all", ...EXECUTION_STATUSES]).default("all"),
  limit: z.union([z.string().regex(/^[1-9]\d?$/), z.number()])
    .transform(Number).pipe(z.number().int().min(1).max(50)).default(25),
  cursor: z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/).optional(),
}).strict();
export type ExecutionHistoryQuery = z.infer<typeof executionHistoryQuerySchema>;

/** Explicit public projection: never serialize an execution database object. */
export type ExecutionHistoryItem = {
  id: string;
  workflowName: string;
  version: number;
  status: ExecutionHistoryStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  resumeAt: string | null;
  durationMs: number | null;
  failureSummary: string | null;
};

export function executionTimestamp(value: string | null): string {
  return value === null ? "—" : new Date(value).toISOString().replace("T", " ").replace(".000Z", " UTC").replace("Z", " UTC");
}

export function executionDuration(value: number | null): string {
  if (value === null) return "—";
  return value < 1000 ? `${value} ms` : `${(value / 1000).toFixed(1)} s`;
}

export function executionHistoryHref(query: ExecutionHistoryQuery, cursor?: string): string {
  const params = new URLSearchParams({ status: query.status, limit: String(query.limit) });
  if (cursor) params.set("cursor", cursor);
  return `/executions?${params.toString()}`;
}
