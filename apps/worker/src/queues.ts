import { WORKFLOW_EXECUTION_QUEUE_NAME } from "@flowforge/validation";

/**
 * Queue names.
 *
 * Workflow executions reuse the foundation jobs queue until a dedicated
 * execution fleet is introduced.
 */
export const QUEUE_NAMES = {
  jobs: WORKFLOW_EXECUTION_QUEUE_NAME,
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];
