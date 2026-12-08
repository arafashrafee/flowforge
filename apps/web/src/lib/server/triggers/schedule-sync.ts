import type { Prisma } from "@flowforge/db";
import {
  findWorkflowTrigger,
  parseWorkflowExecutionGraph,
  scheduleIntervalMs,
} from "@flowforge/validation";

/**
 * Keep WorkflowSchedule in step with the active version. Call inside the same
 * transaction that changes Workflow.activeVersionId. A schedule-triggered
 * version (re)starts its clock one interval after activation; any other
 * trigger removes the schedule.
 */
export async function syncWorkflowSchedule(
  tx: Prisma.TransactionClient,
  params: { organizationId: string; workflowId: string; publishedVersionId: string; content: unknown },
): Promise<void> {
  const graph = parseWorkflowExecutionGraph(params.content);
  const trigger = graph ? findWorkflowTrigger(graph) : null;
  const config = trigger?.data.config;
  if (config?.kind !== "scheduleTrigger") {
    await tx.workflowSchedule.deleteMany({ where: { workflowId: params.workflowId } });
    return;
  }

  const intervalMs = scheduleIntervalMs(config);
  const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp()::timestamptz(3) AS now`;
  if (!clock) throw new Error("Schedule clock unavailable");
  const nextRunAt = new Date(clock.now.getTime() + intervalMs);
  const data = {
    publishedVersionId: params.publishedVersionId,
    intervalSeconds: intervalMs / 1000,
    nextRunAt,
    lastRunAt: null,
    lastOutcome: null,
  };
  await tx.workflowSchedule.upsert({
    where: { workflowId: params.workflowId },
    create: { workflowId: params.workflowId, organizationId: params.organizationId, ...data },
    update: data,
  });
}
