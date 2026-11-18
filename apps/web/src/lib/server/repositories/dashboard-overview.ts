import { db } from "@flowforge/db";
import { executionHistoryTenant, listWorkflowExecutionsForOrganization } from "./workflow-executions";

const RECENT_EXECUTION_LIMIT = 4;

/** All-time persisted counts for one authorized workspace. */
export async function readDashboardOverview(organizationId: string) {
  const [workflowCount, groups, recent] = await Promise.all([
    db.workflow.count({ where: { organizationId } }),
    db.workflowExecution.groupBy({
      by: ["status"],
      where: executionHistoryTenant(organizationId),
      _count: { _all: true },
    }),
    listWorkflowExecutionsForOrganization(organizationId, { status: "all", limit: RECENT_EXECUTION_LIMIT }),
  ]);

  const counts = { QUEUED: 0, RUNNING: 0, COMPLETED: 0, FAILED: 0 };
  for (const group of groups) counts[group.status] = group._count._all;

  const terminalCount = counts.COMPLETED + counts.FAILED;
  return {
    workflowCount,
    counts,
    executionCount: terminalCount + counts.QUEUED + counts.RUNNING,
    successRate: terminalCount === 0 ? null : counts.COMPLETED / terminalCount,
    recentExecutions: recent.executions,
  };
}
