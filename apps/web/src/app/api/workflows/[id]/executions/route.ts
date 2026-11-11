import { NextResponse } from "next/server";
import { workflowExecutionRequestSchema, z } from "@flowforge/validation";

import { requireApiOrganizationContext, requireApiPermission } from "@/lib/server/authorization";
import { createQueuedWorkflowExecution } from "@/lib/server/repositories/workflow-executions";

type RouteContext = { params: Promise<{ id: string }> };
const paramsSchema = z.object({ id: z.string().uuid() });
const MAX_EXECUTION_REQUEST_BYTES = 65_536;

async function readExecutionBody(request: Request): Promise<
  | { ok: true; body: unknown }
  | { ok: false; status: 400 | 413 }
> {
  const reader = request.body?.getReader();
  if (!reader) return { ok: true, body: {} };
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_EXECUTION_REQUEST_BYTES) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, status: 413 };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400 };
  } finally {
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
    return { ok: true, body: text.trim() ? JSON.parse(text) as unknown : {} };
  } catch {
    return { ok: false, status: 400 };
  }
}

export async function POST(request: Request, { params }: RouteContext): Promise<NextResponse> {
  const parsed = paramsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "Invalid workflow id." }, { status: 400 });

  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;
  const denied = await requireApiPermission(context, "workflow:execute");
  if (denied) return denied;

  const bodyResult = await readExecutionBody(request);
  if (!bodyResult.ok) {
    return NextResponse.json(
      { error: bodyResult.status === 413 ? "Execution input is too large." : "Execution input is invalid." },
      { status: bodyResult.status },
    );
  }
  const parsedBody = workflowExecutionRequestSchema.safeParse(bodyResult.body);
  if (!parsedBody.success) {
    return NextResponse.json({ error: "Execution input is invalid." }, { status: 400 });
  }

  const result = await createQueuedWorkflowExecution(
    context.organizationId,
    parsed.data.id,
    context.userId,
    parsedBody.data.input,
  );
  if (!result.ok) {
    if (result.reason === "not_found") return NextResponse.json({ error: "Workflow not found." }, { status: 404 });
    return NextResponse.json({ error: "Publish a workflow version before running it." }, { status: 409 });
  }

  return NextResponse.json({
    executionId: result.execution.id,
    status: result.execution.status,
    version: result.execution.version,
  }, { status: 202 });
}
