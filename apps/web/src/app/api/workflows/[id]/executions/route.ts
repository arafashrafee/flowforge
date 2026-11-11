import { NextResponse } from "next/server";
import { z } from "@flowforge/validation";

import { requireApiOrganizationContext, requireApiPermission } from "@/lib/server/authorization";
import { createQueuedWorkflowExecution, failWorkflowExecutionEnqueue } from "@/lib/server/repositories/workflow-executions";
import { enqueueWorkflowExecution } from "@/lib/server/workflow-execution-queue";

type RouteContext = { params: Promise<{ id: string }> };
const paramsSchema = z.object({ id: z.string().uuid() });

export async function POST(_request: Request, { params }: RouteContext): Promise<NextResponse> {
  const parsed = paramsSchema.safeParse(await params);
  if (!parsed.success) return NextResponse.json({ error: "Invalid workflow id." }, { status: 400 });

  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;
  const denied = await requireApiPermission(context, "workflow:execute");
  if (denied) return denied;

  const result = await createQueuedWorkflowExecution(
    context.organizationId,
    parsed.data.id,
    context.userId,
  );
  if (!result.ok) {
    if (result.reason === "not_found") return NextResponse.json({ error: "Workflow not found." }, { status: 404 });
    return NextResponse.json({ error: "Publish a workflow version before running it." }, { status: 409 });
  }

  try {
    await enqueueWorkflowExecution(result.execution.id);
  } catch {
    await failWorkflowExecutionEnqueue(result.execution.id).catch(() => undefined);
    return NextResponse.json({ error: "Execution queue is unavailable." }, { status: 503 });
  }

  return NextResponse.json({
    executionId: result.execution.id,
    status: result.execution.status,
    version: result.execution.version,
  }, { status: 202 });
}
