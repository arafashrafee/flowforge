import { NextResponse } from "next/server";
import { workflowExecutionInputSchema, z } from "@flowforge/validation";

import { getRequestClientIp } from "@/lib/server/client-ip.mjs";
import { consumeRateLimit } from "@/lib/server/rate-limit";
import { readBoundedJsonBody } from "@/lib/server/read-json-body";
import { admitWebhookExecution } from "@/lib/server/repositories/workflow-triggers";
import { readBearerWebhookToken } from "@/lib/server/triggers/webhook-token";

type RouteContext = { params: Promise<{ id: string }> };
const paramsSchema = z.object({ id: z.string().uuid() });
const MAX_WEBHOOK_BODY_BYTES = 65_536;
const idempotencyKeyPattern = /^[A-Za-z0-9._:-]{1,128}$/;
const noStore = { "cache-control": "no-store" };

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { ...noStore, ...headers } });
// One response for unknown workflows, missing webhooks and bad tokens.
const unauthorized = () => json({ error: "Webhook authentication failed." }, 401, { "www-authenticate": "Bearer" });

function clientIdentity(): string {
  try {
    return getRequestClientIp();
  } catch {
    // Outside the FlowForge HTTP server (e.g. `next dev`); DB limits still apply.
    return "unknown";
  }
}

/**
 * Public inbound webhook. Authenticates with `Authorization: Bearer <token>`,
 * accepts an optional flat JSON object as execution input, and queues one
 * run of the workflow's active version when that version starts with a
 * Webhook Trigger.
 */
export async function POST(request: Request, { params }: RouteContext): Promise<NextResponse> {
  if (process.env.WEBHOOK_TRIGGERS_DISABLED === "true") {
    return json({ error: "Webhook triggers are temporarily unavailable." }, 503);
  }
  const parsed = paramsSchema.safeParse(await params);
  const token = readBearerWebhookToken(request.headers.get("authorization"));
  if (!parsed.success || !token) return unauthorized();

  const flood = await consumeRateLimit("webhookIp", clientIdentity());
  if (!flood.allowed) {
    return json({ error: "Too many requests." }, 429, { "retry-after": String(Math.max(1, flood.retryAfterSeconds)) });
  }

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== undefined && contentType !== "" && contentType !== "application/json") {
    return json({ error: "Unsupported content type." }, 415);
  }
  const key = request.headers.get("idempotency-key");
  if (key !== null && !idempotencyKeyPattern.test(key)) {
    return json({ error: "Invalid Idempotency-Key." }, 400);
  }

  const body = await readBoundedJsonBody(request, MAX_WEBHOOK_BODY_BYTES, { allowEmpty: true });
  if (!body.ok) {
    return json({ error: body.status === 413 ? "Webhook payload is too large." : "Invalid JSON payload." }, body.status);
  }
  const input = workflowExecutionInputSchema.safeParse(body.body ?? {});
  if (!input.success) {
    return json({
      error: "Payload must be a flat JSON object of up to 50 string, number, boolean or null fields.",
    }, 400);
  }

  try {
    const result = await admitWebhookExecution({
      workflowId: parsed.data.id.toLowerCase(),
      token,
      idempotencyKey: key,
      input: input.data,
    });
    if (result.ok) return json({ ...result.execution, replayed: result.replayed }, result.replayed ? 200 : 202);
    switch (result.reason) {
      case "unauthorized":
        return unauthorized();
      case "not_webhook":
        return json({ error: "The active version of this workflow does not start with a Webhook Trigger.", code: "WEBHOOK_NOT_ACTIVE" }, 409);
      case "ineligible":
        return json({ error: "The active version of this workflow cannot be run." }, 422);
      case "key_conflict":
        return json({ error: "Idempotency-Key was already used with a different payload.", code: "WEBHOOK_KEY_CONFLICT" }, 409);
      case "limited":
        return json({ error: "Execution admission limit reached." }, 429, { "retry-after": String(result.retryAfter) });
    }
  } catch {
    return json({ error: "Webhook admission is temporarily unavailable." }, 503);
  }
}
