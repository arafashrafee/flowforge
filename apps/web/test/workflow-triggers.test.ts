import { describe, expect, it } from "vitest";
import {
  isEligibleExecutionGraph,
  isEligibleManualExecutionGraph,
  isHttpExecutionEnabled,
  nextScheduleSlot,
  scheduleTriggerConfigSchema,
  workflowDraftContentSchema,
} from "@flowforge/validation";

import { validateWorkflowGraph } from "@/lib/workflows/validate-workflow-graph";
import {
  readBearerWebhookToken,
  webhookDigestMatches,
  webhookTokenDigest,
  generateWebhookToken,
} from "@/lib/server/triggers/webhook-token";

type Kind = "manualTrigger" | "webhookTrigger" | "scheduleTrigger" | "delay";

function node(id: string, kind: Kind) {
  const config = kind === "delay"
    ? { kind, amount: 1, unit: "seconds" }
    : kind === "scheduleTrigger"
      ? { kind, label: "Every hour", description: "", every: 1, unit: "hours" }
      : { kind, label: kind, description: "" };
  return { id, type: kind, position: { x: 0, y: 0 }, data: { kind, label: kind, description: "", config } };
}

function graph(...nodes: ReturnType<typeof node>[]) {
  const edges = nodes.slice(1).map((target, index) => ({ id: `e${index}`, source: nodes[index]!.id, target: target.id }));
  return { schemaVersion: 1, nodes, edges };
}

describe("schedule trigger configuration", () => {
  it("accepts intervals from 1 minute to 30 days", () => {
    for (const [every, unit] of [[1, "minutes"], [24, "hours"], [30, "days"], [43_200, "minutes"]] as const) {
      expect(scheduleTriggerConfigSchema.safeParse({ kind: "scheduleTrigger", label: "S", description: "", every, unit }).success).toBe(true);
    }
  });

  it("rejects zero, fractional and too-long intervals, in node and draft form", () => {
    for (const [every, unit] of [[0, "minutes"], [1.5, "hours"], [31, "days"], [721, "hours"]] as const) {
      const config = { kind: "scheduleTrigger", label: "S", description: "", every, unit };
      expect(scheduleTriggerConfigSchema.safeParse(config).success).toBe(false);
      const start = node("t", "scheduleTrigger");
      const draft = { schemaVersion: 1, nodes: [{ ...start, data: { ...start.data, config } }], edges: [] };
      expect(workflowDraftContentSchema.safeParse(draft).success).toBe(false);
    }
  });
});

describe("nextScheduleSlot", () => {
  const hour = 3_600_000;
  const base = new Date("2026-01-01T00:00:00.000Z");

  it("returns the next aligned slot strictly after now", () => {
    expect(nextScheduleSlot(base, hour, new Date("2026-01-01T00:00:00.000Z")).toISOString()).toBe("2026-01-01T01:00:00.000Z");
    expect(nextScheduleSlot(base, hour, new Date("2026-01-01T00:59:59.999Z")).toISOString()).toBe("2026-01-01T01:00:00.000Z");
  });

  it("skips every missed slot after an outage", () => {
    expect(nextScheduleSlot(base, hour, new Date("2026-01-03T05:30:00.000Z")).toISOString()).toBe("2026-01-03T06:00:00.000Z");
  });

  it("advances one interval when the clock is behind the slot", () => {
    expect(nextScheduleSlot(base, hour, new Date("2025-12-31T00:00:00.000Z")).toISOString()).toBe("2026-01-01T01:00:00.000Z");
  });

  it("refuses non-positive intervals", () => {
    expect(() => nextScheduleSlot(base, 0, base)).toThrow(RangeError);
  });
});

describe("trigger graph rules", () => {
  it("treats every trigger type as the single start node", () => {
    for (const kind of ["manualTrigger", "webhookTrigger", "scheduleTrigger"] as const) {
      const draft = graph(node("t", kind), node("d", "delay"));
      expect(validateWorkflowGraph(draft.nodes as never, draft.edges as never)).toEqual([]);
      expect(isEligibleExecutionGraph(draft, kind)).toBe(true);
      expect(isEligibleManualExecutionGraph(draft)).toBe(true);
    }
  });

  it("requires the expected trigger type for automated admission", () => {
    const draft = graph(node("t", "manualTrigger"), node("d", "delay"));
    expect(isEligibleExecutionGraph(draft, "webhookTrigger")).toBe(false);
    expect(isEligibleExecutionGraph(draft, "scheduleTrigger")).toBe(false);
  });

  it("rejects two triggers of different types and inbound edges to a trigger", () => {
    const two = { schemaVersion: 1, nodes: [node("a", "manualTrigger"), node("b", "webhookTrigger")], edges: [] };
    expect(validateWorkflowGraph(two.nodes as never, two.edges as never).map((issue) => issue.code)).toContain("multiple-triggers");
    expect(isEligibleExecutionGraph(two)).toBe(false);

    const inbound = { schemaVersion: 1, nodes: [node("d", "delay"), node("t", "scheduleTrigger")], edges: [{ id: "e", source: "d", target: "t" }] };
    expect(validateWorkflowGraph(inbound.nodes as never, inbound.edges as never).map((issue) => issue.code)).toContain("trigger-has-input");
  });
});

describe("HTTP Request node admission", () => {
  const http = (id: string, config: Record<string, unknown> = {}) => {
    const full = { kind: "httpRequest", method: "GET", url: "https://api.example.com/health", headers: [], body: "", ...config };
    return { id, type: "httpRequest", position: { x: 0, y: 0 }, data: { kind: "httpRequest", label: "HTTP", description: "", config: full } };
  };
  const chain = (...nodes: { id: string }[]) => ({ schemaVersion: 1, nodes,
    edges: nodes.slice(1).map((target, index) => ({ id: `e${index}`, source: nodes[index]!.id, target: target.id })) });

  it("is off unless the operator flag is exactly true", () => {
    expect(isHttpExecutionEnabled({})).toBe(false);
    expect(isHttpExecutionEnabled({ HTTP_EXECUTION_ENABLED: "1" })).toBe(false);
    expect(isHttpExecutionEnabled({ HTTP_EXECUTION_ENABLED: "TRUE" })).toBe(false);
    expect(isHttpExecutionEnabled({ HTTP_EXECUTION_ENABLED: "true" })).toBe(true);
  });

  it("refuses HTTP nodes unless allowed, and admits strict GET nodes when allowed", () => {
    const draft = chain(node("t", "webhookTrigger"), http("h"));
    expect(isEligibleExecutionGraph(draft, "webhookTrigger")).toBe(false);
    expect(isEligibleManualExecutionGraph(draft)).toBe(false);
    expect(isEligibleExecutionGraph(draft, "webhookTrigger", { allowHttp: true })).toBe(true);
    expect(isEligibleManualExecutionGraph(draft, { allowHttp: true })).toBe(true);
    const withCredential = chain(node("t", "manualTrigger"), http("h", { credentialId: "0b6f1c1e-5d2a-4a8e-9c1f-3b7f3f0d2a11" }));
    expect(isEligibleManualExecutionGraph(withCredential, { allowHttp: true })).toBe(true);
  });

  it("refuses non-GET, headers, bodies, unknown options and non-public URLs even when allowed", () => {
    for (const config of [
      { method: "POST" },
      { headers: [{ key: "X-A", value: "b" }] },
      { body: "x" },
      { followRedirects: true },
      { url: "http://127.0.0.1/admin" },
      { url: "https://metadata.google.internal/" },
      { url: "https://api.example.com/x?token=1" },
    ]) {
      expect(isEligibleManualExecutionGraph(chain(node("t", "manualTrigger"), http("h", config)), { allowHttp: true })).toBe(false);
    }
  });

  it("caps HTTP nodes per graph", () => {
    const five = chain(node("t", "manualTrigger"), ...[1, 2, 3, 4, 5].map((n) => http(`h${n}`)));
    const six = chain(node("t", "manualTrigger"), ...[1, 2, 3, 4, 5, 6].map((n) => http(`h${n}`)));
    expect(isEligibleManualExecutionGraph(five, { allowHttp: true })).toBe(true);
    expect(isEligibleManualExecutionGraph(six, { allowHttp: true })).toBe(false);
  });
});

describe("webhook tokens", () => {
  it("generates high-entropy tokens and stores only a digest", () => {
    const first = generateWebhookToken();
    const second = generateWebhookToken();
    expect(first.token).not.toBe(second.token);
    expect(first.digest).toBe(webhookTokenDigest(first.token));
    expect(first.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(first.hint).toBe(first.token.slice(-4));
  });

  it("parses only well-formed bearer headers", () => {
    const { token } = generateWebhookToken();
    expect(readBearerWebhookToken(`Bearer ${token}`)).toBe(token);
    expect(readBearerWebhookToken(token)).toBeNull();
    expect(readBearerWebhookToken(`Basic ${token}`)).toBeNull();
    expect(readBearerWebhookToken(`Bearer ${token} extra`)).toBeNull();
    expect(readBearerWebhookToken("Bearer ffwh_short")).toBeNull();
    expect(readBearerWebhookToken(null)).toBeNull();
  });

  it("matches digests only when one is stored", () => {
    const { token, digest } = generateWebhookToken();
    expect(webhookDigestMatches(webhookTokenDigest(token), digest)).toBe(true);
    expect(webhookDigestMatches(webhookTokenDigest(token), null)).toBe(false);
    expect(webhookDigestMatches(webhookTokenDigest(`${token}x`), digest)).toBe(false);
    expect(webhookDigestMatches("0".repeat(64), null)).toBe(false);
  });
});
