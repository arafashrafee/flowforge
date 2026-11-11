import { describe, expect, it } from "vitest";
import {
  MAX_WORKFLOW_STEPS,
  runWorkflowSnapshot,
} from "../src/processors/workflow-graph-runner.js";

const trigger = {
  id: "trigger",
  type: "manualTrigger",
  position: { x: 0, y: 0 },
  data: {
    kind: "manualTrigger",
    label: "Manual Trigger",
    description: "",
    config: { kind: "manualTrigger", label: "Manual Trigger", description: "" },
  },
};

function condition(id: string, field = "state", operator = "equals", value = "ready") {
  return {
    id,
    type: "condition",
    position: { x: 0, y: 0 },
    data: {
      kind: "condition",
      label: "Condition",
      description: "",
      config: { kind: "condition", field, operator, value },
    },
  };
}

function snapshot(nodes: unknown[], edges: unknown[]) {
  return { schemaVersion: 1, nodes, edges };
}

describe("safe workflow graph runner", () => {
  it("follows only the selected condition branch and never evaluates an unselected HTTP node", () => {
    const graph = snapshot(
      [trigger, condition("check"), {
        id: "http",
        type: "httpRequest",
        position: { x: 0, y: 0 },
        data: {
          kind: "httpRequest",
          label: "HTTP Request",
          description: "",
          config: { kind: "httpRequest", method: "GET", url: "https://example.com", headers: [], body: "" },
        },
      }],
      [
        { id: "start", source: "trigger", target: "check" },
        { id: "false-path", source: "check", sourceHandle: "false", target: "http" },
      ],
    );

    expect(runWorkflowSnapshot(graph, { state: "ready" })).toEqual({
      steps: ["trigger", "check"],
      decisions: [{ nodeId: "check", branch: "true" }],
    });
    expect(() => runWorkflowSnapshot(graph, { state: "other" })).toThrowError(
      expect.objectContaining({ code: "UNSUPPORTED_NODE" }),
    );
  });

  it.each([
    ["equals", "ready", true],
    ["not_equals", "blocked", true],
    ["contains", "ead", true],
    ["greater_than", "4", true],
    ["less_than", "6", true],
  ])("uses deterministic %s condition semantics", (operator, value, expected) => {
    const result = runWorkflowSnapshot(
      snapshot([trigger, condition("check", "state", operator, value)], [
        { id: "start", source: "trigger", target: "check" },
      ]),
      { state: operator === "greater_than" || operator === "less_than" ? 5 : "ready" },
    );
    expect(result.decisions[0]?.branch).toBe(expected ? "true" : "false");
  });

  it("fails deterministically on missing fields, nonnumeric comparisons, and cycles", () => {
    const simple = snapshot([trigger, condition("check", "score", "greater_than", "3")], [
      { id: "start", source: "trigger", target: "check" },
    ]);
    expect(() => runWorkflowSnapshot(simple, {})).toThrowError(
      expect.objectContaining({ code: "MISSING_CONDITION_FIELD" }),
    );
    expect(() => runWorkflowSnapshot(simple, { score: "many" })).toThrowError(
      expect.objectContaining({ code: "INVALID_CONDITION_VALUE" }),
    );

    const cyclic = snapshot([trigger, condition("cycle")], [
      { id: "start", source: "trigger", target: "cycle" },
      { id: "loop", source: "cycle", sourceHandle: "true", target: "cycle" },
    ]);
    expect(() => runWorkflowSnapshot(cyclic, { state: "ready" })).toThrowError(
      expect.objectContaining({ code: "INVALID_GRAPH" }),
    );
  });

  it("executes at most 200 steps and rejects oversized snapshots", () => {
    const nodes: unknown[] = [trigger];
    const edges: unknown[] = [];
    let previous = "trigger";
    for (let index = 0; index < MAX_WORKFLOW_STEPS - 1; index += 1) {
      const id = `condition-${index}`;
      nodes.push(condition(id, "go", "equals", "yes"));
      edges.push({ id: `edge-${index}`, source: previous, ...(previous === "trigger" ? {} : { sourceHandle: "true" }), target: id });
      previous = id;
    }
    expect(runWorkflowSnapshot(snapshot(nodes, edges), { go: "yes" }).steps).toHaveLength(MAX_WORKFLOW_STEPS);

    nodes.push(condition("too-many", "go", "equals", "yes"));
    edges.push({ id: "too-many-edge", source: previous, sourceHandle: "true", target: "too-many" });
    expect(() => runWorkflowSnapshot(snapshot(nodes, edges), { go: "yes" })).toThrowError(
      expect.objectContaining({ code: "INVALID_GRAPH" }),
    );
  });
});
