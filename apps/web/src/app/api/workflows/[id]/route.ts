import { NextRequest, NextResponse } from "next/server";
import { z } from "@flowforge/validation";

import {
  requireApiOrganizationContext,
  requireApiPermission,
} from "@/lib/server/authorization";
import {
  deleteWorkflowForOrganization,
  findWorkflowForOrganization,
  updateWorkflowForOrganization,
} from "@/lib/server/repositories/workflows";

const updateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).optional().nullable(),
  })
  .refine((value) => value.name !== undefined || value.description !== undefined, {
    message: "At least one field is required.",
  });

type RouteParams = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  const resolved = await params;
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(context, "workflow:read");
  if (permissionDenied) return permissionDenied;

  const workflow = await findWorkflowForOrganization(context.organizationId, resolved.id);
  if (!workflow) {
    return NextResponse.json({ error: "Workflow not found." }, { status: 404 });
  }
  return NextResponse.json({ workflow });
}

export async function PATCH(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  const resolved = await params;
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(context, "workflow:write");
  if (permissionDenied) return permissionDenied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed.", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const workflow = await updateWorkflowForOrganization(
    context.organizationId,
    resolved.id,
    parsed.data,
  );
  if (!workflow) {
    return NextResponse.json({ error: "Workflow not found." }, { status: 404 });
  }
  return NextResponse.json({ workflow });
}

export async function DELETE(_request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  const resolved = await params;
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(context, "workflow:delete");
  if (permissionDenied) return permissionDenied;

  const deleted = await deleteWorkflowForOrganization(context.organizationId, resolved.id);
  if (!deleted) {
    return NextResponse.json({ error: "Workflow not found." }, { status: 404 });
  }
  return new NextResponse(null, { status: 204 });
}
