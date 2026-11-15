import { expect, it } from "vitest";
import { planWorkflowHttpAttempt, runWorkflowSnapshot, WorkflowRunError } from "../src/processors/workflow-graph-runner.js";

const node = <T extends {kind: string}>(id: string, config: T) => ({id, type: config.kind, position: {x: 0, y: 0}, data: {kind: config.kind, label: id, description: "", config}});
const http = node("http", {kind: "httpRequest", method: "GET", url: "https://api.example.com/health", headers: [], body: ""});
const graph = {
  schemaVersion: 1,
  nodes: [node("start", {kind: "manualTrigger", label: "Start", description: ""}), http,
    node("check", {kind: "condition", field: "ok", operator: "equals", value: "true", nodeOutput: {nodeId: "http", field: "ok"}}),
    node("yes", {kind: "delay", amount: 1, unit: "seconds"}), node("no", {kind: "delay", amount: 2, unit: "seconds"})],
  edges: [{id: "a", source: "start", target: "http"}, {id: "b", source: "http", target: "check"},
    {id: "c", source: "check", target: "yes", sourceHandle: "true"}, {id: "d", source: "check", target: "no", sourceHandle: "false"}],
};
const checkpoint = (ok = true) => ({version: 2, phase: "afterHttp", steps: ["start", "http"], decisions: [], nextNodeId: "check",
  outputs: [{nodeId: "http", statusCode: ok ? 200 : 503, ok, durationMs: 2, bytesReceived: 4}]});
function code(fn: () => unknown, expected: string) {
  try { fn(); throw Error("Expected rejection"); } catch (error) { expect(error).toBeInstanceOf(WorkflowRunError); expect((error as WorkflowRunError).code).toBe(expected); }
}
it.each([true, false])("uses committed metadata instead of tenant input, survives Delay replay (%s)", (ok) => {
  const result = planWorkflowHttpAttempt(graph, {ok: !ok}, checkpoint(ok));
  const branch = ok ? "yes" : "no";
  expect(result.steps).toEqual(["start", "http", "check", branch]);
  expect(result.decisions).toEqual([{nodeId: "check", branch: String(ok)}]);
  expect(result.delay?.milliseconds).toBe(ok ? 1000 : 2000);
  const saved = {...checkpoint(ok), phase: "afterDelay", steps: result.steps, decisions: result.decisions, nextNodeId: null};
  expect(planWorkflowHttpAttempt(graph, {ok: !ok}, saved).outputs).toEqual(checkpoint(ok).outputs);
  code(() => planWorkflowHttpAttempt(graph, {}, {...saved, decisions: [{nodeId: "check", branch: String(!ok)}]}), "INVALID_CHECKPOINT");
});
it.each(["missing", "yes", "check", "__proto__", "constructor", "prototype"])("rejects missing, future, non-HTTP or reserved output reference %s", (nodeId) => {
  const changed = structuredClone(graph);
  Object.assign(changed.nodes[2]!.data.config, {nodeOutput: {nodeId, field: "ok"}});
  expect(() => planWorkflowHttpAttempt(changed, {ok: true}, checkpoint())).toThrow(WorkflowRunError);
});
it.each(["body", "headers", "url", "unknown"])("rejects unsupported output field %s", (field) => {
  const changed = structuredClone(graph);
  Object.assign(changed.nodes[2]!.data.config, {nodeOutput: {nodeId: "http", field}});
  code(() => planWorkflowHttpAttempt(changed, {ok: true}, checkpoint()), "INVALID_GRAPH");
});
it.each([
  {credentials: "secret"}, {proxy: "http://internal"}, {timeout: 1}, {method: "POST"},
  {headers: [{key: "Authorization", value: "secret"}]}, {body: "secret"},
  {url: "https://user:secret@api.example.com/health"}, {url: "https://api.example.com/health?token=secret"},
  {url: "https://127.0.0.1/"},
])("checks raw HTTP options before legacy parsing %#", (patch) => {
  const changed = structuredClone(graph);
  Object.assign(changed.nodes[1]!.data.config, patch);
  code(() => planWorkflowHttpAttempt(changed, {}), "HTTP_REQUEST_UNSUPPORTED");
});
it("checks raw HTTP options even on an unselected branch", () => {
  const changed = structuredClone(graph);
  changed.nodes[0] = node("start", {kind: "manualTrigger", label: "Start", description: ""});
  // Start -> condition; true ends at Delay, false selects the HTTP node.
  changed.edges = [{id: "a", source: "start", target: "check"}, {id: "b", source: "check", target: "yes", sourceHandle: "true"},
    {id: "c", source: "check", target: "http", sourceHandle: "false"}, {id: "d", source: "http", target: "no"}];
  Object.assign(changed.nodes[2]!.data.config, {nodeOutput: undefined});
  Object.assign(changed.nodes[1]!.data.config, {credentials: "secret"});
  code(() => planWorkflowHttpAttempt(changed, {ok: true}), "HTTP_REQUEST_UNSUPPORTED");
});
it("keeps the default runner HTTP gate closed", () => {
  code(() => runWorkflowSnapshot(graph, {}), "UNSUPPORTED_NODE");
});
it("preserves literal dotted input fields with no output operand", () => {
  const changed = structuredClone(graph);
  Object.assign(changed.nodes[2]!.data.config, {nodeOutput: undefined, field: "http.ok"});
  expect(planWorkflowHttpAttempt(changed, {"http.ok": true}, checkpoint(false)).decisions).toEqual([{nodeId: "check", branch: "true"}]);
});
it("rejects legacy progress claiming a completed metadata condition without outputs", () => {
  const changed = structuredClone(graph);
  changed.edges = [{id: "a", source: "start", target: "check"}, {id: "b", source: "check", target: "yes", sourceHandle: "true"},
    {id: "c", source: "check", target: "no", sourceHandle: "false"}, {id: "d", source: "yes", target: "http"}];
  const legacy = {steps: ["start", "check", "yes"], decisions: [{nodeId: "check", branch: "true"}], nextNodeId: "http"};
  code(() => planWorkflowHttpAttempt(changed, {ok: true}, legacy), "INVALID_CHECKPOINT");
});
it.each(["statusCode", "durationMs", "bytesReceived"] as const)("compares bounded numeric metadata field %s", (field) => {
  const changed = structuredClone(graph);
  Object.assign(changed.nodes[2]!.data.config, {operator: "greater_than", value: "1", nodeOutput: {nodeId: "http", field}});
  expect(planWorkflowHttpAttempt(changed, {}, checkpoint()).decisions).toEqual([{nodeId: "check", branch: "true"}]);
});
it("rejects more than five HTTP nodes before yielding any intent", () => {
  const nodes = Array.from({length: 6}, (_, i) => ({...structuredClone(http), id: `http-${i}`}));
  const changed = {schemaVersion: 1, nodes: [graph.nodes[0], ...nodes], edges: nodes.map((item, i) => ({id: `e-${i}`, source: i ? nodes[i - 1]!.id : "start", target: item.id}))};
  code(() => planWorkflowHttpAttempt(changed, {}), "INVALID_GRAPH");
});
