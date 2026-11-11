import { Queue } from "bullmq";
import { Redis } from "ioredis";
import {
  WORKFLOW_EXECUTION_JOB_NAME,
  WORKFLOW_EXECUTION_QUEUE_NAME,
  workflowExecutionJobPayloadSchema,
} from "@flowforge/validation";
import { getWebEnv } from "@/lib/server/env";

export async function enqueueWorkflowExecution(executionId: string): Promise<void> {
  const payload = workflowExecutionJobPayloadSchema.parse({ executionId });
  const redis = new Redis(getWebEnv().REDIS_URL, { maxRetriesPerRequest: null });
  const queue = new Queue(WORKFLOW_EXECUTION_QUEUE_NAME, { connection: redis });
  try {
    await queue.add(WORKFLOW_EXECUTION_JOB_NAME, payload, {
      jobId: `workflow-execution-${executionId}`,
      attempts: 3,
      backoff: { type: "exponential", delay: 2_000 },
      removeOnComplete: { age: 3_600, count: 1_000 },
      removeOnFail: false,
    });
  } finally {
    try {
      await queue.close();
    } catch {
      // Queue acceptance is authoritative; cleanup errors must not report a
      // successfully enqueued execution as failed to the caller.
    } finally {
      redis.disconnect();
    }
  }
}
