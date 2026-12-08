import { db, Prisma } from "@flowforge/db";
import {
  findWorkflowTrigger,
  isEligibleExecutionGraph,
  isHttpExecutionEnabled,
  nextScheduleSlot,
  parseWorkflowExecutionGraph,
} from "@flowforge/validation";
import { safeErrorName, type Logger } from "./logger.js";

export const SCHEDULE_DISPATCH_INTERVAL_MS = 15_000;
const MAX_SLOTS_PER_TICK = 50;
/** Shared with manual and webhook admission. */
const ACTIVE_WORKSPACE_LIMIT = 10;

export type ScheduleSlotOutcome = "QUEUED" | "SKIPPED_ACTIVE_LIMIT" | "REMOVED_STALE";

/**
 * Fire at most one due schedule slot. The schedule row is claimed with
 * FOR UPDATE SKIP LOCKED, so concurrent workers never fire the same slot; the
 * (workflowId, SCHEDULE, slot) unique key backs that up at the table level.
 * Returns null when no slot is due.
 */
export async function fireNextDueSchedule(): Promise<{ workflowId: string; outcome: ScheduleSlotOutcome } | null> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '1200ms'`;
    await tx.$executeRaw`SET LOCAL statement_timeout = '2500ms'`;
    const [due] = await tx.$queryRaw<{
      workflowId: string;
      organizationId: string;
      publishedVersionId: string;
      intervalSeconds: number;
      nextRunAt: Date;
      now: Date;
    }[]>`
      SELECT "workflowId", "organizationId", "publishedVersionId", "intervalSeconds", "nextRunAt",
        clock_timestamp()::timestamptz(3) AS now
      FROM "WorkflowSchedule"
      WHERE "nextRunAt" <= clock_timestamp()
      ORDER BY "nextRunAt"
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    `;
    if (!due) return null;
    const { workflowId, organizationId, now } = due;

    // Stale rows (version deactivated outside the sync path, trigger changed,
    // or an ineligible graph) are removed rather than fired.
    const workflow = await tx.workflow.findFirst({
      where: { id: workflowId, organizationId },
      select: { activeVersion: { select: { id: true, content: true } } },
    });
    const version = workflow?.activeVersion;
    const graph = version ? parseWorkflowExecutionGraph(version.content) : null;
    if (
      !version || version.id !== due.publishedVersionId || !graph ||
      findWorkflowTrigger(graph).type !== "scheduleTrigger" ||
      !isEligibleExecutionGraph(version.content, "scheduleTrigger", { allowHttp: isHttpExecutionEnabled(process.env) })
    ) {
      await tx.workflowSchedule.delete({ where: { workflowId } });
      return { workflowId, outcome: "REMOVED_STALE" as const };
    }

    // Serialize the active-run count with manual and webhook admission.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${organizationId})::bigint)`;
    const active = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "WorkflowExecution"
      WHERE "organizationId" = ${organizationId} AND status IN ('QUEUED', 'RUNNING')
      LIMIT ${ACTIVE_WORKSPACE_LIMIT}
    `;
    let outcome: ScheduleSlotOutcome = "SKIPPED_ACTIVE_LIMIT";
    if (active.length < ACTIVE_WORKSPACE_LIMIT) {
      try {
        await tx.workflowExecution.create({
          data: {
            organizationId, workflowId, publishedVersionId: version.id,
            triggerSource: "SCHEDULE", triggerKey: `slot:${due.nextRunAt.toISOString()}`,
            input: {} as Prisma.InputJsonValue, nextDispatchAt: now, createdAt: now,
          },
          select: { id: true },
        });
      } catch (error) {
        // The slot already fired; only advance the schedule.
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
      }
      outcome = "QUEUED";
    }

    await tx.workflowSchedule.update({
      where: { workflowId },
      data: {
        nextRunAt: nextScheduleSlot(due.nextRunAt, due.intervalSeconds * 1000, now),
        lastRunAt: now,
        lastOutcome: outcome,
      },
    });
    return { workflowId, outcome };
  }, { isolationLevel: "ReadCommitted", maxWait: 1000, timeout: 5000 });
}

/** Fire every due slot, bounded per tick. */
export async function dispatchDueSchedules(): Promise<Record<ScheduleSlotOutcome, number>> {
  const counts: Record<ScheduleSlotOutcome, number> = { QUEUED: 0, SKIPPED_ACTIVE_LIMIT: 0, REMOVED_STALE: 0 };
  for (let index = 0; index < MAX_SLOTS_PER_TICK; index += 1) {
    const fired = await fireNextDueSchedule();
    if (!fired) break;
    counts[fired.outcome] += 1;
  }
  return counts;
}

export function startScheduleDispatcher(logger: Logger): { close: () => void } {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const result = await dispatchDueSchedules();
      if (result.QUEUED || result.SKIPPED_ACTIVE_LIMIT || result.REMOVED_STALE) {
        logger.info(result, "workflow schedules dispatched");
      }
    } catch (error) {
      logger.error({ errorName: safeErrorName(error) }, "workflow schedule dispatch failed");
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), SCHEDULE_DISPATCH_INTERVAL_MS);
  timer.unref();
  return { close: () => clearInterval(timer) };
}
