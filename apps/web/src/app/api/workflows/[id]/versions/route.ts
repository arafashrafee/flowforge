import { NextResponse } from "next/server";

import {
  requireApiOrganizationContext,
  requireApiPermission,
} from "@/lib/server/authorization";
import { listWorkflowVersions } from "@/lib/server/repositories/workflows";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: RouteContext): Promise<NextResponse> {
  const resolved = await params;
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(context, "workflow:read");
  if (permissionDenied) return permissionDenied;

  const versions = await listWorkflowVersions(context.organizationId, resolved.id);
  if (versions === null) {
    return NextResponse.json({ error: "Workflow not found." }, { status: 404 });
  }
  return NextResponse.json({ versions });
}
