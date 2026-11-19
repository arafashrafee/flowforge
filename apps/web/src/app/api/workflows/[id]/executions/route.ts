import { NextResponse } from "next/server";
import { workflowExecutionRequestSchema, z } from "@flowforge/validation";

import { requireApiOrganizationContext, requireApiPermission } from "@/lib/server/authorization";
import { createQueuedWorkflowExecution } from "@/lib/server/repositories/workflow-executions";

type RouteContext = { params: Promise<{ id: string }> };
const paramsSchema = z.object({ id: z.string().uuid() });
const MAX_EXECUTION_REQUEST_BYTES = 65_536;
const idempotencyKeyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const bodySchema = workflowExecutionRequestSchema.extend({ publishedVersionId: z.string().uuid() });
const unavailable = () => NextResponse.json({ error: "Execution admission is temporarily unavailable." }, { status: 503 });

function canonicalOrigin(): string | null {
  try {
    const url = new URL(process.env.AUTH_URL ?? "");
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    if (url.protocol === "https:") return url.origin;
    if (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return url.origin;
  } catch {
    // Missing or malformed configuration fails closed.
  }
  return null;
}

async function readExecutionBody(request: Request): Promise<
  | { ok: true; body: unknown }
  | { ok: false; status: 400 | 413 }
> {
  const reader = request.body?.getReader();
  if (!reader) return { ok: false, status: 400 };
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => undefined);
  }, 5000);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_EXECUTION_REQUEST_BYTES) {
        void reader.cancel().catch(() => undefined);
        return { ok: false, status: 413 };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400 };
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }

  try {
    const bytes = new Uint8Array(byteLength);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return timedOut ? { ok: false, status: 400 } : { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400 };
  }
}

export async function POST(request: Request, { params }: RouteContext): Promise<NextResponse> {
  const parsed = paramsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "Invalid workflow id." }, { status: 400 });

  try {
    const { context, response } = await requireApiOrganizationContext({ requireActiveWorkspace: true });
    if (response) return response;
    const denied = await requireApiPermission(context, "workflow:execute");
    if (denied) return denied;

    const expectedOrigin = canonicalOrigin();
    if (!expectedOrigin || process.env.MANUAL_EXECUTION_ADMISSION_DISABLED === "true") return unavailable();
    if (request.headers.get("origin") !== expectedOrigin) {
      return NextResponse.json({ error: "Request forbidden." }, { status: 403 });
    }
    if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return NextResponse.json({ error: "Unsupported content type." }, { status: 415 });
    }
    const key = request.headers.get("idempotency-key");
    if (!key || !idempotencyKeyPattern.test(key)) {
      return NextResponse.json({ error: "Invalid execution request." }, { status: 400 });
    }

    const body = await readExecutionBody(request);
    if (!body.ok) {
      return NextResponse.json(
        { error: body.status === 413 ? "Execution input is too large." : "Invalid execution request." },
        { status: body.status },
      );
    }
    const parsedBody = bodySchema.safeParse(body.body);
    if (!parsedBody.success) return NextResponse.json({ error: "Invalid execution request." }, { status: 400 });

    const result = await createQueuedWorkflowExecution({
      organizationId: context.organizationId,
      workflowId: parsed.data.id.toLowerCase(),
      actorId: context.userId,
      key: key.toLowerCase(),
      publishedVersionId: parsedBody.data.publishedVersionId.toLowerCase(),
      input: parsedBody.data.input ?? {},
    });
    if (result.ok) return NextResponse.json(result.execution, { status: 202 });
    switch (result.reason) {
      case "forbidden":
        return NextResponse.json({ error: "Request forbidden." }, { status: 403 });
      case "not_found":
        return NextResponse.json({ error: "Workflow not found." }, { status: 404 });
      case "version_changed":
        return NextResponse.json({ error: "The requested version is not active." }, { status: 409 });
      case "key_conflict":
        return NextResponse.json({ error: "The execution request key cannot be reused." }, { status: 409 });
      case "ineligible":
        return NextResponse.json({ error: "This published version cannot be run." }, { status: 422 });
      case "limited":
        return NextResponse.json({ error: "Execution admission limit reached." }, {
          status: 429, headers: { "Retry-After": String(result.retryAfter) },
        });
    }
  } catch {
    return unavailable();
  }
}
