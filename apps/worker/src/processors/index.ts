import type { Job } from "bullmq";
import {
  JOB_NAMES,
  echoJobPayloadSchema,
  failingJobPayloadSchema,
  type EchoJobPayload,
} from "../jobs.js";
import { processWorkflowExecutionJob } from "./workflow-execution.js";

export interface ProcessorContext {
  /** Logger bound to the current job (jobId + name already included). */
  log: (msg: string) => void;
}

/**
 * Processors for the foundation `flowforge-jobs` queue.
 *
 * Contract: every processor validates its payload with a zod schema before
 * doing work, and returns a JSON-serializable result stored on the job.
 * The workflow engine (Phase 3) will replace these handlers wholesale, but
 * the validation + structured-log + retry contract defined here is the
 * pattern all future processors follow.
 */

export async function processEchoJob(
  job: Job<EchoJobPayload>,
  _ctx: ProcessorContext,
): Promise<{ echoed: string; receivedAt: string; startedAt: string; finishedAt: string }> {
  const payload = echoJobPayloadSchema.parse(job.data);

  // Simulate a small amount of work so integration tests and the smoke
  // script can observe queued -> active -> completed transitions.
  if (payload.delayMs && payload.delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, payload.delayMs));
  }

  const startedAt = new Date().toISOString();
  return {
    echoed: payload.message,
    receivedAt: startedAt,
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}

export async function processFailingJob(job: Job<{ route: string }>): Promise<never> {
  const payload = failingJobPayloadSchema.parse(job.data);
  throw new Error(`Intentional failure on route=${payload.route} (attempt ${job.attemptsMade + 1})`);
}

/** Resolve a processor for a given job name. Returns null for unknown names. */
export function resolveProcessor(
  name: string,
): ((job: Job, ctx: ProcessorContext) => Promise<unknown>) | null {
  switch (name) {
    case JOB_NAMES.echo:
      return (job, ctx) => processEchoJob(job as Job<EchoJobPayload>, ctx);
    case JOB_NAMES.failing:
      return (job) => processFailingJob(job);
    case JOB_NAMES.execution:
      return (job) => processWorkflowExecutionJob(job);
    default:
      return null;
  }
}
