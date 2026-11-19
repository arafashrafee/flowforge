import { db } from "@flowforge/db";
import { analyticsWindow, type AnalyticsDays, type ExecutionAnalytics } from "@/lib/execution-analytics";
import type { ExecutionHistoryStatus } from "@/lib/execution-history";

/** One aggregate per UTC creation day and current status for an authorized workspace. */
export async function readExecutionAnalytics(
  organizationId: string,
  days: AnalyticsDays,
  now = new Date(),
): Promise<ExecutionAnalytics> {
  const window = analyticsWindow(days, now);
  // Prisma stores createdAt as timestamp(3) without time zone, using UTC.
  // Keep comparisons on the unmodified column so the tenant/date index is usable.
  const groups = await db.$queryRaw<{ day: string; status: ExecutionHistoryStatus; count: bigint }[]>`
    SELECT to_char(e."createdAt"::date, 'YYYY-MM-DD') AS day, e.status, COUNT(*) AS count
    FROM "WorkflowExecution" AS e
    JOIN "Workflow" AS w ON w.id = e."workflowId" AND w."organizationId" = e."organizationId"
    JOIN "WorkflowPublished" AS v ON v.id = e."publishedVersionId"
    JOIN "Workflow" AS vw ON vw.id = v."workflowId" AND vw."organizationId" = e."organizationId"
    WHERE e."organizationId" = ${organizationId}
      AND e."createdAt" >= ${window.startDay}::date
      AND e."createdAt" < ${window.endDay}::date
    GROUP BY e."createdAt"::date, e.status
  `;
  const bins = new Map(window.daily.map((day) => [day.day, day]));
  const statuses = { QUEUED: 0, RUNNING: 0, COMPLETED: 0, FAILED: 0 };
  let total = 0;
  for (const group of groups) {
    const bin = bins.get(group.day);
    if (!bin) throw new Error("Unexpected analytics day");
    const count = Number(group.count);
    bin.count += count;
    statuses[group.status] += count;
    total += count;
  }
  const terminal = statuses.COMPLETED + statuses.FAILED;
  return { ...window, statuses, total, successRate: terminal ? statuses.COMPLETED / terminal : null };
}
