/**
 * Queue names.
 *
 * The architecture plan defines flowforge-executions / flowforge-schedules /
 * flowforge-email for the real workflow engine later. In Phase 0.3 we only
 * operate the general-purpose `flowforge-jobs` queue used by the foundation
 * job set (echo), so nothing here is executed yet by the engine.
 */
export const QUEUE_NAMES = {
  jobs: "flowforge-jobs",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];
