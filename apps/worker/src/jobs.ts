import { WORKFLOW_EXECUTION_JOB_NAME, z } from "@flowforge/validation";

/**
 * Job names registered on the `flowforge-jobs` queue.
 *
 * Keep this list in sync with `src/processors/index.ts` — the worker
 * processor switches on these names. The engine will replace this
 * `jobs` queue set in Phase 3.
 */
export const JOB_NAMES = {
  echo: "echo",
  failing: "failing", // used to exercise retry/backoff in tests
  execution: WORKFLOW_EXECUTION_JOB_NAME,
} as const;

export type JobName = (typeof JOB_NAMES)[keyof typeof JOB_NAMES];

/** Payload schema for the `echo` job — the minimal Phase 0.3 test job. */
export const echoJobPayloadSchema = z.object({
  message: z.string().min(1).max(1_000),
  delayMs: z.number().int().min(0).max(10_000).optional(),
});

export type EchoJobPayload = z.infer<typeof echoJobPayloadSchema>;

/** Payload for the deliberately-failing job (retry semantics tests). */
export const failingJobPayloadSchema = z.object({
  route: z.string().min(1),
});

export type FailingJobPayload = z.infer<typeof failingJobPayloadSchema>;
