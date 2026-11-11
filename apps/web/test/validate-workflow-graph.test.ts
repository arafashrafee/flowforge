import { describe, expect, it } from "vitest";

import { validateWorkflowGraph, wouldCreateCycle } from "@/lib/workflows/validate-workflow-graph";
import type { WorkflowEditorNodeData } from "@/components/workflows/workflow-editor";

const node = (id: string, kind: WorkflowEditorNodeData["kind"]) => ({
  id,
  position: { x: 0, y: 0 },
  type: kind,
  data: {
    kind,
    label: kind,
    description: kind,
    config:
      kind === "manualTrigger"
        ? { kind, label: kind, description: kind }
        : kind === "httpRequest"
          ? { kind, method: "GET", url: "https://example.com", headers: [], body: "" }
          : kind === "condition"
            ? { kind, field: "status", operator: "equals", value: "ok" }
            : { kind, amount: 30, unit: "seconds" },
  },
}) as unknown as Parameters<typeof validateWorkflowGraph>[0][number];

describe("validateWorkflowGraph", () => {
  it("accepts a valid connected workflow", () => {
    const issues = validateWorkflowGraph(
      [node("trigger", "manualTrigger"), node("http", "httpRequest")],
      [{ id: "edge-1", source: "trigger", target: "http" }],
    );
    expect(issues).toHaveLength(0);
  });

  it("reports a missing trigger", () => {
    const issues = validateWorkflowGraph([node("http", "httpRequest")], []);
    expect(issues.some((issue) => issue.code === "missing-trigger")).toBe(true);
  });

  it("reports multiple triggers", () => {
    const issues = validateWorkflowGraph(
      [node("first-trigger", "manualTrigger"), node("second-trigger", "manualTrigger")],
      [],
    );
    expect(issues.some((issue) => issue.code === "multiple-triggers")).toBe(true);
  });

  it("reports invalid node configuration", () => {
    const invalid = node("http", "httpRequest");
    invalid.data.config = {
      kind: "httpRequest",
      method: "GET",
      url: "",
      headers: [],
      body: "",
    };

    const issues = validateWorkflowGraph([invalid], []);
    expect(issues.some((issue) => issue.code === "invalid-configuration" && issue.nodeIds?.includes("http"))).toBe(true);
  });

  it("rejects non-HTTP protocols in HTTP Request nodes", () => {
    const invalid = node("http", "httpRequest");
    invalid.data.config = {
      kind: "httpRequest",
      method: "GET",
      url: "file:///etc/hosts",
      headers: [],
      body: "",
    };

    expect(validateWorkflowGraph([invalid], [])).toContainEqual(
      expect.objectContaining({ code: "invalid-configuration", nodeIds: ["http"] }),
    );
  });

  it("reports an unknown node kind that shadows an object property", () => {
    const invalid = node("invalid", "constructor" as WorkflowEditorNodeData["kind"]);
    expect(validateWorkflowGraph([invalid], [])).toContainEqual(
      expect.objectContaining({ code: "unknown-node-type", nodeIds: ["invalid"] }),
    );
  });

  it("reports a self connection", () => {
    const issues = validateWorkflowGraph(
      [node("trigger", "manualTrigger")],
      [{ id: "edge-self", source: "trigger", target: "trigger" }],
    );
    expect(issues.some((issue) => issue.code === "self-loop")).toBe(true);
  });

  it("reports a duplicate connection", () => {
    const issues = validateWorkflowGraph(
      [node("trigger", "manualTrigger"), node("http", "httpRequest")],
      [
        { id: "edge-1", source: "trigger", target: "http" },
        { id: "edge-2", source: "trigger", target: "http" },
      ],
    );
    expect(issues.some((issue) => issue.code === "duplicate-edge")).toBe(true);
  });

  it("reports a cycle", () => {
    const graphNodes = [node("a", "manualTrigger"), node("b", "httpRequest")];
    const graphEdges = [
      { id: "edge-1", source: "a", target: "b" },
      { id: "edge-2", source: "b", target: "a" },
    ];
    const issues = validateWorkflowGraph(graphNodes, graphEdges);
    expect(issues.some((issue) => issue.code === "cycle")).toBe(true);
  });

  it("reports an unreachable node", () => {
    const issues = validateWorkflowGraph(
      [node("trigger", "manualTrigger"), node("orphan", "httpRequest")],
      [],
    );
    expect(issues.some((issue) => issue.code === "unreachable-node" && issue.nodeIds?.includes("orphan"))).toBe(true);
  });

  it("reports a dangling edge", () => {
    const issues = validateWorkflowGraph(
      [node("trigger", "manualTrigger")],
      [{ id: "edge-1", source: "trigger", target: "missing" }],
    );
    expect(issues.some((issue) => issue.code === "invalid-endpoint")).toBe(true);
  });

  it("rejects adding a cycle before storing the edge", () => {
    expect(wouldCreateCycle([{ id: "first", source: "a", target: "b" }], "b", "a")).toBe(true);
    expect(wouldCreateCycle([{ id: "first", source: "a", target: "b" }], "b", "c")).toBe(false);
  });
});
