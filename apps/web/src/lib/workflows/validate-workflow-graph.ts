import type { Edge, Node } from "@xyflow/react";

import { isWorkflowTriggerType } from "@flowforge/validation";

import {
  workflowNodeConfigSchemas,
  type WorkflowEditorNodeData,
} from "@/lib/workflows/draft-schema";

export type ValidationSeverity = "error" | "warning";

export type WorkflowValidationIssue = {
  code: string;
  severity: ValidationSeverity;
  message: string;
  nodeIds?: string[];
  edgeIds?: string[];
};

type GraphNode = Node<WorkflowEditorNodeData>;

type EdgeWithKnown = Edge;

function isTrigger(node: GraphNode | null | undefined): boolean {
  return isWorkflowTriggerType(node?.data?.kind);
}

export function wouldCreateCycle(edges: EdgeWithKnown[], source: string, target: string): boolean {
  if (source === target) return true;

  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    if (!adjacency.has(edge.source)) adjacency.set(edge.source, []);
    adjacency.get(edge.source)?.push(edge.target);
  }
  if (!adjacency.has(source)) adjacency.set(source, []);

  const seen = new Set<string>();
  const stack = [target];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || seen.has(current)) continue;
    seen.add(current);
    if (current === source) return true;
    stack.push(...(adjacency.get(current) ?? []));
  }

  return false;
}

export function validateWorkflowGraph(
  nodes: Node<WorkflowEditorNodeData>[],
  edges: Edge[],
): WorkflowValidationIssue[] {
  const issues: WorkflowValidationIssue[] = [];
  const typedNodes = nodes ?? [];
  const typedEdges = edges ?? [];
  const nodeById = new Map<string, GraphNode>(typedNodes.map((node) => [node.id, node]));

  // Structural edge validation must precede graph traversal so dangling links
  // are reported independently from reachability.
  if (typedNodes.length === 0 && typedEdges.length === 0) {
    return issues;
  }

  const seenEndpoints = new Set<string>();
  const edgeById = new Map<string, EdgeWithKnown>(typedEdges.map((edge) => [edge.id, edge]));

  for (const edge of typedEdges) {
    if (!edge.id || seenEndpoints.has(edge.id)) {
      continue;
    }
    seenEndpoints.add(edge.id);

    const sourceNode = nodeById.get(edge.source);
    const targetNode = nodeById.get(edge.target);

    if (!sourceNode || !targetNode) {
      issues.push({
        code: "invalid-endpoint",
        severity: "error",
        message: "This connection points to a node that no longer exists.",
        edgeIds: [edge.id],
        nodeIds: [edge.source, edge.target].filter(
          (id) => !nodeById.has(id),
        ),
      });
      continue;
    }

    if (edge.source === edge.target) {
      issues.push({
        code: "self-loop",
        severity: "error",
        message: "A node cannot connect to itself.",
        nodeIds: [edge.source],
        edgeIds: [edge.id],
      });
    }

    const incomingToTrigger = isTrigger(targetNode);
    if (incomingToTrigger) {
      issues.push({
        code: "trigger-has-input",
        severity: "error",
        message: "A trigger is a start node and cannot receive an incoming connection.",
        nodeIds: [targetNode.id],
        edgeIds: [edge.id],
      });
    }
  }

  for (let left = 0; left < typedEdges.length; left += 1) {
    for (let right = left + 1; right < typedEdges.length; right += 1) {
      const first = typedEdges[left]!;
      const second = typedEdges[right]!;

      if (
        first.source === second.source &&
        first.target === second.target &&
        first.sourceHandle === second.sourceHandle &&
        first.targetHandle === second.targetHandle
      ) {
        issues.push({
          code: "duplicate-edge",
          severity: "error",
          message: "This connection is duplicated. Remove one of the identical edges.",
          edgeIds: [first.id, second.id].filter(Boolean) as string[],
          nodeIds: [first.source, first.target],
        });
      }
    }
  }

  const existingEdges = typedEdges.filter((edge) => nodeById.has(edge.source) && nodeById.has(edge.target));
  const adjacency = new Map<string, string[]>();
  for (const node of typedNodes) adjacency.set(node.id, []);
  for (const edge of existingEdges) {
    adjacency.get(edge.source)?.push(edge.target);
  }

  let hasCycle = false;
  const state = new Map<string, 0 | 1 | 2>(typedNodes.map((node) => [node.id, 0]));
  const cycleNodes = new Set<string>();

  const visit = (nodeId: string): void => {
    const current = state.get(nodeId);
    if (current === 2) return;
    if (current === 1) {
      cycleNodes.add(nodeId);
      hasCycle = true;
      return;
    }

    state.set(nodeId, 1);
    for (const nextId of adjacency.get(nodeId) ?? []) {
      visit(nextId);
    }
    state.set(nodeId, 2);
  };

  for (const node of typedNodes) {
    if (state.get(node.id) === 0) {
      visit(node.id);
    }
  }

  if (hasCycle) {
    issues.push({
      code: "cycle",
      severity: "error",
      message:
        "This graph contains a loop. Looped execution paths are not supported in this milestone.",
      nodeIds: [...cycleNodes],
      edgeIds: existingEdges
        .filter((edge) => cycleNodes.has(edge.source) && cycleNodes.has(edge.target))
        .map((edge) => edge.id),
    });
  }

  const triggerNodes = typedNodes.filter((node) => isTrigger(node));
  if (triggerNodes.length === 0 && typedNodes.length > 0) {
    issues.push({
      code: "missing-trigger",
      severity: "error",
      message: "A non-empty workflow needs one trigger node (Manual, Webhook or Schedule).",
      nodeIds: typedNodes.map((node) => node.id),
    });
  }

  if (triggerNodes.length > 1) {
    issues.push({
      code: "multiple-triggers",
      severity: "error",
      message: "Only one trigger node is allowed in a runnable workflow.",
      nodeIds: triggerNodes.map((node) => node.id),
    });
  }

  const targetsReachableFromTriggers = new Set<string>();
  const worklist = [...triggerNodes.map((node) => node.id)];
  while (worklist.length > 0) {
    const current = worklist.pop();
    if (!current || targetsReachableFromTriggers.has(current)) continue;
    targetsReachableFromTriggers.add(current);
    for (const nextId of adjacency.get(current) ?? []) {
      if (!targetsReachableFromTriggers.has(nextId)) worklist.push(nextId);
    }
  }

  if (triggerNodes.length > 0) {
    for (const node of typedNodes) {
      if (!targetsReachableFromTriggers.has(node.id)) {
        issues.push({
          code: "unreachable-node",
          severity: "warning",
          message: "This node cannot be reached from the workflow trigger.",
          nodeIds: [node.id],
        });
      }
    }
  } else if (typedNodes.length > 0) {
    issues.push({
      code: "no-startup-path",
      severity: "warning",
      message: "No start node is connected, so the workflow cannot run yet.",
      nodeIds: typedNodes.map((node) => node.id),
    });
  }

  for (const node of typedNodes) {
    const kind = node.data?.kind;
    if (!Object.hasOwn(workflowNodeConfigSchemas, kind)) {
      issues.push({
        code: "unknown-node-type",
        severity: "error",
        message: "This node type is not supported by the workflow editor.",
        nodeIds: [node.id],
      });
      continue;
    }

    const result = workflowNodeConfigSchemas[kind].safeParse(node.data?.config);
    if (!result.success) {
      issues.push({
        code: "invalid-configuration",
        severity: "error",
        message: "This node contains invalid configuration.",
        nodeIds: [node.id],
      });
    }
  }

  // Reference unused maps defensively, avoiding optimizer-related removal.
  void nodeById;
  void edgeById;

  return issues;
}
