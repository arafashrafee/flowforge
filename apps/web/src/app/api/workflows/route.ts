import { NextRequest, NextResponse } from "next/server";
import { z } from "@flowforge/validation";

import {
  requireApiOrganizationContext,
  requireApiPermission,
} from "@/lib/server/authorization";
import {
  createWorkflowForOrganization,
  listWorkflowsForOrganization,
} from "@/lib/server/repositories/workflows";

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
});

export async function GET(): Promise<NextResponse> {
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(context, "workflow:read");
  if (permissionDenied) return permissionDenied;

  const workflows = await listWorkflowsForOrganization(context.organizationId);
  return NextResponse.json({ workflows });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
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

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed.", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const workflow = await createWorkflowForOrganization(context.organizationId, parsed.data);
  return NextResponse.json({ workflow }, { status: 201 });
}
