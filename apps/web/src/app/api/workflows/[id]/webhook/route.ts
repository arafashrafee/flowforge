import { NextResponse } from "next/server";
import { z } from "@flowforge/validation";

import { requireApiOrganizationContext, requireApiPermission } from "@/lib/server/authorization";
import {
  getWorkflowTriggerSummary,
  revokeWorkflowWebhookToken,
  rotateWorkflowWebhookToken,
} from "@/lib/server/repositories/workflow-triggers";

type RouteContext = { params: Promise<{ id: string }> };
const paramsSchema = z.object({ id: z.string().uuid() });
const noStore = { "cache-control": "no-store" };
const notFound = () => NextResponse.json({ error: "Workflow not found." }, { status: 404, headers: noStore });

/** Trigger state for the workflow; never includes token material. */
export async function GET(_request: Request, { params }: RouteContext): Promise<NextResponse> {
  const parsed = paramsSchema.safeParse(await params);
  if (!parsed.success) return notFound();
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;
  const denied = await requireApiPermission(context, "workflow:read");
  if (denied) return denied;
  const summary = await getWorkflowTriggerSummary(context.organizationId, parsed.data.id.toLowerCase());
  return summary ? NextResponse.json(summary, { headers: noStore }) : notFound();
}

/** Create or rotate the webhook token. The response is the only copy of it. */
export async function POST(_request: Request, { params }: RouteContext): Promise<NextResponse> {
  const parsed = paramsSchema.safeParse(await params);
  if (!parsed.success) return notFound();
  const { context, response } = await requireApiOrganizationContext({ requireActiveWorkspace: true });
  if (response) return response;
  const denied = await requireApiPermission(context, "workflow:publish");
  if (denied) return denied;
  const rotated = await rotateWorkflowWebhookToken(context.organizationId, parsed.data.id.toLowerCase(), context.userId);
  return rotated ? NextResponse.json(rotated, { status: 201, headers: noStore }) : notFound();
}

/** Revoke the webhook token; later deliveries fail with 401. */
export async function DELETE(_request: Request, { params }: RouteContext): Promise<NextResponse> {
  const parsed = paramsSchema.safeParse(await params);
  if (!parsed.success) return notFound();
  const { context, response } = await requireApiOrganizationContext({ requireActiveWorkspace: true });
  if (response) return response;
  const denied = await requireApiPermission(context, "workflow:publish");
  if (denied) return denied;
  await revokeWorkflowWebhookToken(context.organizationId, parsed.data.id.toLowerCase());
  return new NextResponse(null, { status: 204, headers: noStore });
}
