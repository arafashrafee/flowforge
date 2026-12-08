import { z } from "zod";

export const WORKFLOW_DRAFT_SCHEMA_VERSION = 1;

export const workflowNodeTypeSchema = z.enum([
  "manualTrigger",
  "webhookTrigger",
  "scheduleTrigger",
  "httpRequest",
  "condition",
  "delay",
]);
export type WorkflowNodeType = z.infer<typeof workflowNodeTypeSchema>;

const httpMethods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const conditionOperators = ["equals", "not_equals", "greater_than", "less_than", "contains"] as const;
const delayUnits = ["seconds", "minutes", "hours"] as const;

export const manualTriggerConfigSchema = z.object({
  kind: z.literal("manualTrigger"),
  label: z.string().trim().min(1).max(80),
  description: z.string().trim().max(240),
});

export const WORKFLOW_TRIGGER_TYPES = ["manualTrigger", "webhookTrigger", "scheduleTrigger"] as const;
export type WorkflowTriggerType = (typeof WORKFLOW_TRIGGER_TYPES)[number];

/** Every runnable graph starts at exactly one node of a trigger type. */
export function isWorkflowTriggerType(type: unknown): type is WorkflowTriggerType {
  return typeof type === "string" && (WORKFLOW_TRIGGER_TYPES as readonly string[]).includes(type);
}

export const webhookTriggerConfigSchema = z.object({
  kind: z.literal("webhookTrigger"),
  label: z.string().trim().min(1).max(80),
  description: z.string().trim().max(240),
});

const scheduleUnits = ["minutes", "hours", "days"] as const;
const scheduleUnitMs = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 } as const;
export const MIN_SCHEDULE_INTERVAL_MS = 60_000;
export const MAX_SCHEDULE_INTERVAL_MS = 30 * 86_400_000;

/** Fixed interval between scheduled runs, in milliseconds. */
export function scheduleIntervalMs(config: { every: number; unit: (typeof scheduleUnits)[number] }): number {
  return config.every * scheduleUnitMs[config.unit];
}

const scheduleTriggerObjectSchema = z.object({
  kind: z.literal("scheduleTrigger"),
  label: z.string().trim().min(1).max(80),
  description: z.string().trim().max(240),
  every: z.coerce.number().int().min(1).max(43_200),
  unit: z.enum(scheduleUnits),
});

function checkScheduleInterval(
  config: { every: number; unit: (typeof scheduleUnits)[number] },
  ctx: z.RefinementCtx,
  path: (string | number)[],
): void {
  const milliseconds = scheduleIntervalMs(config);
  if (milliseconds < MIN_SCHEDULE_INTERVAL_MS || milliseconds > MAX_SCHEDULE_INTERVAL_MS) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Schedule interval must be between 1 minute and 30 days.", path });
  }
}

export const scheduleTriggerConfigSchema = scheduleTriggerObjectSchema
  .superRefine((config, ctx) => checkScheduleInterval(config, ctx, ["every"]));

export const httpRequestConfigSchema = z.object({
  kind: z.literal("httpRequest"),
  method: z.enum(httpMethods),
  url: z.string().trim().min(1).max(2048)
    .url("Enter a valid HTTP(S) URL.")
    .regex(/^https?:\/\//i, "Enter a valid HTTP(S) URL."),
  headers: z.array(
    z.object({
      key: z.string().trim().max(120),
      value: z.string().trim().max(1000),
    }),
  ).max(50),
  body: z.string().max(8000),
  /** Tenant-owned credential reference (Phase 6B). Only the id is stored; never a secret. */
  credentialId: z.string().uuid().optional(),
});

export const conditionNodeOutputSchema = z.object({
  nodeId: z.string().min(1).max(128).refine((id) => !["__proto__", "prototype", "constructor"].includes(id)),
  field: z.enum(["statusCode", "ok", "durationMs", "bytesReceived"]),
}).strict();

export const conditionConfigSchema = z.object({
  kind: z.literal("condition"),
  field: z.string().trim().min(1).max(120),
  nodeOutput: conditionNodeOutputSchema.optional(),
  operator: z.enum(conditionOperators),
  value: z.string().trim().max(500),
});

export const MAX_WORKFLOW_DELAY_MS = 24 * 60 * 60 * 1000;
const delayUnitMs = { seconds: 1000, minutes: 60000, hours: 3600000 } as const;

export const delayConfigSchema = z.object({
  kind: z.literal("delay"),
  amount: z.coerce.number().finite().gt(0).max(86400),
  unit: z.enum(delayUnits),
});

export const workflowNodeConfigSchema = z.discriminatedUnion("kind", [
  manualTriggerConfigSchema,
  webhookTriggerConfigSchema,
  scheduleTriggerObjectSchema,
  httpRequestConfigSchema,
  conditionConfigSchema,
  delayConfigSchema,
]);
export type WorkflowNodeConfig = z.infer<typeof workflowNodeConfigSchema>;

export const workflowNodeConfigSchemas = {
  manualTrigger: manualTriggerConfigSchema,
  webhookTrigger: webhookTriggerConfigSchema,
  scheduleTrigger: scheduleTriggerConfigSchema,
  httpRequest: httpRequestConfigSchema,
  condition: conditionConfigSchema,
  delay: delayConfigSchema,
} as const;

export const workflowDraftNodeSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    type: workflowNodeTypeSchema,
    position: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
    data: z.object({
      kind: workflowNodeTypeSchema,
      label: z.string().trim().min(1).max(80),
      description: z.string().trim().max(240),
      config: workflowNodeConfigSchema,
    }).strict(),
  })
  .strict()
  .superRefine((node, ctx) => {
    if (node.data.config.kind === "delay") {
      const milliseconds = node.data.config.amount * delayUnitMs[node.data.config.unit];
      if (milliseconds < 1 || milliseconds > MAX_WORKFLOW_DELAY_MS) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Delay must be between 1 millisecond and 24 hours.", path: ["data", "config", "amount"] });
      }
    }
    if (node.data.config.kind === "scheduleTrigger") {
      checkScheduleInterval(node.data.config, ctx, ["data", "config", "every"]);
    }
    if (node.type !== node.data.kind) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Node type must match its configuration kind.", path: ["type"] });
    }
    if (node.data.kind !== node.data.config.kind) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Node configuration does not match its kind.", path: ["data", "config", "kind"] });
    }
  });

export const workflowDraftEdgeSchema = z.object({
  id: z.string().trim().min(1).max(128),
  source: z.string().trim().min(1).max(128),
  target: z.string().trim().min(1).max(128),
  sourceHandle: z.string().trim().max(128).nullable().optional(),
  targetHandle: z.string().trim().max(128).nullable().optional(),
}).strict();

export const workflowDraftContentSchema = z
  .object({
    schemaVersion: z.literal(WORKFLOW_DRAFT_SCHEMA_VERSION),
    nodes: z.array(workflowDraftNodeSchema).max(200),
    edges: z.array(workflowDraftEdgeSchema).max(500),
  })
  .strict()
  .superRefine((content, ctx) => {
    const nodeIds = new Set(content.nodes.map((node) => node.id));
    if (nodeIds.size !== content.nodes.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Workflow node IDs must be unique.", path: ["nodes"] });
    }
    const edgeIds = content.edges.map((edge) => edge.id);
    if (new Set(edgeIds).size !== edgeIds.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Workflow edge IDs must be unique.", path: ["edges"] });
    }
    for (const edge of content.edges) {
      if (!nodeIds.has(edge.source)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Edge ${edge.id} references an unknown source node.`, path: ["edges"] });
      }
      if (!nodeIds.has(edge.target)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Edge ${edge.id} references an unknown target node.`, path: ["edges"] });
      }
    }
  });

export type WorkflowEditorNodeData = {
  kind: WorkflowNodeType;
  label: string;
  description: string;
  config: WorkflowNodeConfig;
};
export type WorkflowDraftContent = z.infer<typeof workflowDraftContentSchema>;

export const workflowDraftPayloadSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).optional().nullable(),
  revision: z.number().int().positive().optional(),
  draft: workflowDraftContentSchema.optional(),
}).strict();

/**
 * First schedule slot strictly after `now`, aligned to `previous`. Missed slots
 * are skipped rather than replayed, so an outage never causes a burst of runs.
 */
export function nextScheduleSlot(previous: Date, intervalMs: number, now: Date): Date {
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) throw new RangeError("Invalid schedule interval.");
  const elapsed = now.getTime() - previous.getTime();
  const steps = elapsed < 0 ? 1 : Math.floor(elapsed / intervalMs) + 1;
  return new Date(previous.getTime() + steps * intervalMs);
}
