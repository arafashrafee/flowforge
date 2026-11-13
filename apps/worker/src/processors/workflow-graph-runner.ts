import {
  z,
  workflowDraftContentSchema,
  workflowExecutionInputSchema,
  type WorkflowDraftContent,
  type WorkflowExecutionInput,
  type WorkflowNodeConfig,
} from "@flowforge/validation";

export const MAX_WORKFLOW_STEPS = 200;

export type WorkflowRunErrorCode =
  | "INVALID_GRAPH"
  | "INVALID_CHECKPOINT"
  | "UNSUPPORTED_NODE"
  | "MISSING_CONDITION_FIELD"
  | "INVALID_CONDITION_VALUE"
  | "INVALID_EXECUTION_INPUT"
  | "STEP_LIMIT_EXCEEDED";

export class WorkflowRunError extends Error {
  constructor(readonly code: WorkflowRunErrorCode, message: string) {
    super(message);
    this.name = "WorkflowRunError";
  }
}

type GraphNode = WorkflowDraftContent["nodes"][number];
type GraphEdge = WorkflowDraftContent["edges"][number];
type Decision = { nodeId: string; branch: "true" | "false" };

const checkpointSchema = z.object({
  steps: z.array(z.string()).min(1).max(MAX_WORKFLOW_STEPS),
  decisions: z.array(z.object({ nodeId: z.string(), branch: z.enum(["true", "false"]) }).strict()).max(MAX_WORKFLOW_STEPS),
  nextNodeId: z.string().nullable(),
}).strict();
export type WorkflowCheckpoint = z.infer<typeof checkpointSchema>;

function invalidCheckpoint(): never {
  throw new WorkflowRunError("INVALID_CHECKPOINT", "Execution checkpoint is invalid.");
}

function invalidGraph(): never {
  throw new WorkflowRunError("INVALID_GRAPH", "Published workflow graph is invalid.");
}

function validateExecutionGraph(snapshot: unknown): WorkflowDraftContent {
  const parsed = workflowDraftContentSchema.safeParse(snapshot);
  if (!parsed.success || parsed.data.nodes.length === 0) return invalidGraph();

  const { nodes, edges } = parsed.data;
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const outgoing = new Map<string, GraphEdge[]>();
  const incoming = new Map<string, GraphEdge[]>();
  for (const node of nodes) {
    outgoing.set(node.id, []);
    incoming.set(node.id, []);
  }
  const edgeSignatures = new Set<string>();
  for (const edge of edges) {
    if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) return invalidGraph();
    if (edge.targetHandle != null) return invalidGraph();
    const signature = JSON.stringify([edge.source, edge.target, edge.sourceHandle ?? null, edge.targetHandle ?? null]);
    if (edgeSignatures.has(signature)) return invalidGraph();
    edgeSignatures.add(signature);
    outgoing.get(edge.source)!.push(edge);
    incoming.get(edge.target)!.push(edge);
  }

  const triggers = nodes.filter((node) => node.type === "manualTrigger");
  if (triggers.length !== 1 || incoming.get(triggers[0]!.id)!.length !== 0) return invalidGraph();

  for (const node of nodes) {
    const edgesFromNode = outgoing.get(node.id)!;
    if (node.type === "condition") {
      const trueEdges = edgesFromNode.filter((edge) => edge.sourceHandle === "true");
      const falseEdges = edgesFromNode.filter((edge) => edge.sourceHandle === "false");
      if (
        trueEdges.length > 1 ||
        falseEdges.length > 1 ||
        trueEdges.length + falseEdges.length !== edgesFromNode.length
      ) return invalidGraph();
    } else if (edgesFromNode.length > 1 || edgesFromNode.some((edge) => edge.sourceHandle != null)) {
      // Fan-out is not part of this single-path execution milestone.
      return invalidGraph();
    }
  }

  // Iterative Kahn traversal rejects cycles without recursion or stack growth.
  const indegree = new Map(nodes.map((node) => [node.id, incoming.get(node.id)!.length]));
  const ready = nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
  let visitedCount = 0;
  for (let index = 0; index < ready.length; index += 1) {
    const nodeId = ready[index]!;
    visitedCount += 1;
    for (const edge of outgoing.get(nodeId)!) {
      const next = indegree.get(edge.target)! - 1;
      indegree.set(edge.target, next);
      if (next === 0) ready.push(edge.target);
    }
  }
  if (visitedCount !== nodes.length) return invalidGraph();

  // Published workflows must not contain orphaned nodes, even on the
  // non-selected branch. Only the selected branch is subsequently executed.
  const reachable = new Set<string>();
  const work = [triggers[0]!.id];
  while (work.length > 0) {
    const nodeId = work.pop()!;
    if (reachable.has(nodeId)) continue;
    reachable.add(nodeId);
    for (const edge of outgoing.get(nodeId)!) work.push(edge.target);
  }
  if (reachable.size !== nodes.length) return invalidGraph();

  return parsed.data;
}

function numericValue(value: string | number): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = value.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

function compareCondition(config: Extract<WorkflowNodeConfig, { kind: "condition" }>, input: WorkflowExecutionInput): boolean {
  if (!Object.hasOwn(input, config.field)) {
    throw new WorkflowRunError("MISSING_CONDITION_FIELD", "Condition input field is missing.");
  }
  const actual = input[config.field]!;
  const actualText = actual === null ? "null" : String(actual);
  switch (config.operator) {
    case "equals": return actualText === config.value;
    case "not_equals": return actualText !== config.value;
    case "contains": return actualText.includes(config.value);
    case "greater_than":
    case "less_than": {
      const left = typeof actual === "string" || typeof actual === "number" ? numericValue(actual) : null;
      const right = numericValue(config.value);
      if (left === null || right === null) {
        throw new WorkflowRunError("INVALID_CONDITION_VALUE", "Numeric condition operands must be finite numbers.");
      }
      return config.operator === "greater_than" ? left > right : left < right;
    }
  }
}

/** Deterministically executes one selected path; it never evaluates code or performs I/O. */
export function runWorkflowSnapshot(snapshot: unknown, rawInput: unknown, rawCheckpoint: unknown = null): {
  steps: string[];
  decisions: Decision[];
  delay?: { milliseconds: number; nextNodeId: string | null };
} {
  const graph = validateExecutionGraph(snapshot);
  const parsedInput = workflowExecutionInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throw new WorkflowRunError("INVALID_EXECUTION_INPUT", "Execution input is invalid.");
  }
  const input = parsedInput.data;
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const outgoing = new Map<string, GraphEdge[]>();
  for (const node of graph.nodes) outgoing.set(node.id, []);
  for (const edge of graph.edges) outgoing.get(edge.source)!.push(edge);

  let checkpoint: WorkflowCheckpoint | null = null;
  if (rawCheckpoint !== null) {
    const parsed = checkpointSchema.safeParse(rawCheckpoint);
    if (!parsed.success) return invalidCheckpoint();
    checkpoint = parsed.data;
    let expected: string | null = graph.nodes.find((node) => node.type === "manualTrigger")!.id;
    let decisionIndex = 0;
    const seen = new Set<string>();
    for (const id of checkpoint.steps) {
      if (id !== expected || seen.has(id)) return invalidCheckpoint();
      seen.add(id);
      const node = nodeById.get(id)!;
      const edges: GraphEdge[] = outgoing.get(id)!;
      if (node.type === "condition") {
        const decision = checkpoint.decisions[decisionIndex++];
        if (decision?.nodeId !== id) return invalidCheckpoint();
        expected = edges.find((edge) => edge.sourceHandle === decision.branch)?.target ?? null;
      } else if (node.type === "manualTrigger" || node.type === "delay") {
        expected = edges[0]?.target ?? null;
      } else return invalidCheckpoint();
    }
    if (nodeById.get(checkpoint.steps.at(-1)!)?.type !== "delay" ||
      decisionIndex !== checkpoint.decisions.length || expected !== checkpoint.nextNodeId ||
      (expected !== null && seen.has(expected))) return invalidCheckpoint();
  }
  const steps: string[] = [...(checkpoint?.steps ?? [])];
  const decisions: Decision[] = [...(checkpoint?.decisions ?? [])];
  const visited = new Set<string>(steps);
  let currentId: string | undefined = checkpoint
    ? checkpoint.nextNodeId ?? undefined
    : graph.nodes.find((node) => node.type === "manualTrigger")!.id;
  while (currentId !== undefined) {
    if (steps.length >= MAX_WORKFLOW_STEPS) {
      throw new WorkflowRunError("STEP_LIMIT_EXCEEDED", "Workflow exceeded the execution step limit.");
    }
    const currentNodeId: string = currentId;
    if (visited.has(currentNodeId)) return invalidGraph();
    visited.add(currentNodeId);
    steps.push(currentNodeId);

    const node: GraphNode = nodeById.get(currentNodeId)!;
    const edgesForNode: GraphEdge[] = outgoing.get(currentNodeId)!;
    if (node.type === "manualTrigger") {
      currentId = edgesForNode[0]?.target;
      continue;
    }
    if (node.type === "delay") {
      const config = node.data.config as Extract<WorkflowNodeConfig, { kind: "delay" }>;
      const unitMs = { seconds: 1000, minutes: 60000, hours: 3600000 };
      return { steps, decisions, delay: {
        milliseconds: Math.ceil(config.amount * unitMs[config.unit]),
        nextNodeId: edgesForNode[0]?.target ?? null,
      } };
    }
    if (node.type !== "condition") {
      throw new WorkflowRunError("UNSUPPORTED_NODE", "Selected execution path contains an unsupported node.");
    }

    const branch: "true" | "false" = compareCondition(node.data.config as Extract<WorkflowNodeConfig, { kind: "condition" }>, input)
      ? "true"
      : "false";
    decisions.push({ nodeId: node.id, branch });
    const selectedEdge: GraphEdge | undefined = edgesForNode.find((edge: GraphEdge) => edge.sourceHandle === branch);
    currentId = selectedEdge?.target;
  }

  return { steps, decisions };
}
