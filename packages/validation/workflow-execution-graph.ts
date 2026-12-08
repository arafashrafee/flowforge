import {
  isWorkflowTriggerType,
  workflowDraftContentSchema,
  type WorkflowDraftContent,
  type WorkflowTriggerType,
} from "./workflow-draft.js";
import { httpExecutionRequestSchema } from "./workflow-http.js";

/** Same cap the worker's graph runner enforces. */
export const MAX_HTTP_NODES_PER_GRAPH = 5;

/**
 * Operator switch for HTTP Request nodes. Off unless exactly "true"; the worker
 * additionally refuses to start with it on unless the isolated egress executor
 * is configured and reachable. Pass the server environment explicitly.
 */
export function isHttpExecutionEnabled(env: Record<string, string | undefined>): boolean {
  return env.HTTP_EXECUTION_ENABLED === "true";
}

export interface ExecutionEligibilityOptions {
  /** Admit strict GET HTTP Request nodes and conditions on their outputs. */
  allowHttp?: boolean;
}

type GraphEdge = WorkflowDraftContent["edges"][number];

/** The worker and admission path share the same structural checks. */
export function parseWorkflowExecutionGraph(snapshot: unknown): WorkflowDraftContent | null {
  const parsed = workflowDraftContentSchema.safeParse(snapshot);
  if (!parsed.success || parsed.data.nodes.length === 0) return null;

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
    if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) return null;
    if (edge.targetHandle != null) return null;
    const signature = JSON.stringify([edge.source, edge.target, edge.sourceHandle ?? null, edge.targetHandle ?? null]);
    if (edgeSignatures.has(signature)) return null;
    edgeSignatures.add(signature);
    outgoing.get(edge.source)!.push(edge);
    incoming.get(edge.target)!.push(edge);
  }

  const triggers = nodes.filter((node) => isWorkflowTriggerType(node.type));
  if (triggers.length !== 1 || incoming.get(triggers[0]!.id)!.length !== 0) return null;

  for (const node of nodes) {
    const edgesFromNode = outgoing.get(node.id)!;
    if (node.type === "condition") {
      const trueEdges = edgesFromNode.filter((edge) => edge.sourceHandle === "true");
      const falseEdges = edgesFromNode.filter((edge) => edge.sourceHandle === "false");
      if (
        trueEdges.length > 1 ||
        falseEdges.length > 1 ||
        trueEdges.length + falseEdges.length !== edgesFromNode.length
      ) return null;
    } else if (edgesFromNode.length > 1 || edgesFromNode.some((edge) => edge.sourceHandle != null)) {
      // Fan-out is not part of this single-path execution milestone.
      return null;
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
  if (visitedCount !== nodes.length) return null;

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
  if (reachable.size !== nodes.length) return null;

  return parsed.data;
}

/** The single start node of a structurally valid graph. */
export function findWorkflowTrigger(graph: WorkflowDraftContent): WorkflowDraftContent["nodes"][number] {
  return graph.nodes.find((node) => isWorkflowTriggerType(node.type))!;
}

/**
 * Admission permits only production-supported nodes, across all branches.
 * Pass a trigger type to also require that the graph starts with it.
 */
export function isEligibleExecutionGraph(snapshot: unknown, trigger?: WorkflowTriggerType,
  options: ExecutionEligibilityOptions = {}): boolean {
  const graph = parseWorkflowExecutionGraph(snapshot);
  if (graph === null) return false;
  if (trigger !== undefined && findWorkflowTrigger(graph).type !== trigger) return false;
  const allowHttp = options.allowHttp === true;
  // The draft schema strips unknown keys; check the original stored config so
  // a published HTTP node with extra options (headers, body, method) is refused.
  const rawNodes = snapshot && typeof snapshot === "object" && "nodes" in snapshot && Array.isArray(snapshot.nodes)
    ? (snapshot.nodes as { id?: unknown; data?: { config?: unknown } }[])
    : [];
  const rawConfig = (id: string) => rawNodes.find((node) => node?.id === id)?.data?.config;
  let httpNodes = 0;
  return graph.nodes.every((node) => {
    const config = node.data.config;
    if (isWorkflowTriggerType(config.kind) || config.kind === "delay") return true;
    if (config.kind === "condition") return !config.nodeOutput || allowHttp;
    if (config.kind === "httpRequest" && allowHttp) {
      httpNodes += 1;
      return httpNodes <= MAX_HTTP_NODES_PER_GRAPH && httpExecutionRequestSchema.safeParse(rawConfig(node.id)).success;
    }
    return false;
  });
}

/** Any trigger type may be started manually by an ADMIN, e.g. to test it. */
export function isEligibleManualExecutionGraph(snapshot: unknown, options: ExecutionEligibilityOptions = {}): boolean {
  return isEligibleExecutionGraph(snapshot, undefined, options);
}
