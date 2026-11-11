import { z } from "zod";

export const WORKFLOW_EXECUTION_QUEUE_NAME = "flowforge-jobs";
export const WORKFLOW_EXECUTION_JOB_NAME = "workflow-execution";

/** Queue messages contain a database identity only, never workflow content. */
export const workflowExecutionJobPayloadSchema = z.object({
  executionId: z.string().uuid(),
}).strict();

const executionInputKeySchema = z.string()
  .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,119}$/)
  .refine((key) => key !== "constructor" && key !== "prototype", "Reserved input key.");
const executionInputValueSchema = z.union([
  z.string().max(1000),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

/** Safe scalar context for condition nodes; never interpreted as code or paths. */
export const workflowExecutionInputSchema = z.record(executionInputKeySchema, executionInputValueSchema)
  .superRefine((input, ctx) => {
    if (Object.keys(input).length > 50) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Execution input supports at most 50 fields." });
    }
  });
export type WorkflowExecutionInput = z.infer<typeof workflowExecutionInputSchema>;

export const workflowExecutionRequestSchema = z.object({
  input: workflowExecutionInputSchema.optional(),
}).strict();

export type WorkflowExecutionJobPayload = z.infer<typeof workflowExecutionJobPayloadSchema>;
