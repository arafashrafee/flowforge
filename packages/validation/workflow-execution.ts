import { z } from "zod";

export const WORKFLOW_EXECUTION_QUEUE_NAME = "flowforge-jobs";
export const WORKFLOW_EXECUTION_JOB_NAME = "workflow-execution";

/** Queue messages contain a database identity only, never workflow content. */
export const workflowExecutionJobPayloadSchema = z.object({
  executionId: z.string().uuid(),
}).strict();

export type WorkflowExecutionJobPayload = z.infer<typeof workflowExecutionJobPayloadSchema>;
