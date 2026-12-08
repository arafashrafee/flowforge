import type { Job } from "bullmq";
import { httpAllowedTargetsEnvironmentSchema, isHttpExecutionEnabled } from "@flowforge/validation";
import type { Logger } from "../logger.js";
import { createGuardedWorkflowExecutionProcessor } from "../processors/workflow-execution.js";
import { checkEgressExecutor, createEgressTransport } from "./client.js";
import { parseEgressSecret } from "./protocol.js";

export type ExecutionProcessor = (job: Job) => Promise<unknown>;

/**
 * Decide, once at startup, whether this worker may run HTTP Request nodes.
 *
 * Off (the default) returns undefined: the production processor keeps
 * rejecting HTTP nodes. On, every prerequisite must hold or startup fails —
 * the worker never silently falls back to sending requests itself:
 *  - EGRESS_EXECUTOR_URL and EGRESS_SHARED_SECRET are set and valid,
 *  - HTTP_EXECUTION_ALLOWED_TARGETS is a non-empty exact-URL list,
 *  - the isolated executor answers its health check.
 */
export async function configureHttpExecution(env: Record<string, string | undefined>, logger: Logger,
  probe: typeof checkEgressExecutor = checkEgressExecutor): Promise<ExecutionProcessor | undefined> {
  if (!isHttpExecutionEnabled(env)) {
    logger.info("HTTP Request nodes disabled (HTTP_EXECUTION_ENABLED is not true)");
    return undefined;
  }
  const url = env.EGRESS_EXECUTOR_URL;
  if (!url) throw new Error("HTTP_EXECUTION_ENABLED=true requires EGRESS_EXECUTOR_URL.");
  const secret = parseEgressSecret(env.EGRESS_SHARED_SECRET);
  const allowedTargets = httpAllowedTargetsEnvironmentSchema.parse(env.HTTP_EXECUTION_ALLOWED_TARGETS);
  if (allowedTargets.length === 0) throw new Error("HTTP_EXECUTION_ENABLED=true requires HTTP_EXECUTION_ALLOWED_TARGETS.");
  if (!(await probe({ url, secret }))) throw new Error("Egress executor is unreachable; refusing to enable HTTP Request nodes.");
  logger.info({ targets: allowedTargets.length }, "HTTP Request nodes enabled through the isolated egress executor");
  return createGuardedWorkflowExecutionProcessor({ transport: createEgressTransport({ url, secret }), allowedTargets });
}
