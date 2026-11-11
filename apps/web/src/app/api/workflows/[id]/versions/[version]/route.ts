import { NextResponse } from "next/server";
import { z } from "@flowforge/validation";

import {
  requireApiOrganizationContext,
  requireApiPermission,
} from "@/lib/server/authorization";
import { findWorkflowVersion } from "@/lib/server/repositories/workflows";

const versionParams = z.object({
  id: z.string().uuid(),
  version: z.coerce.number().int().positive(),
});

type RouteContext = { params: Promise<{ id: string; version: string }> };

export async function GET(_request: Request, { params }: RouteContext): Promise<NextResponse> {
  const resolved = await params;
  const parsed = versionParams.safeParse(resolved);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid workflow or version." }, { status: 400 });
  }

  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(context, "workflow:read");
  if (permissionDenied) return permissionDenied;

  const version = await findWorkflowVersion(context.organizationId, parsed.data.id, parsed.data.version);
  if (!version) {
    return NextResponse.json({ error: "Workflow version not found." }, { status: 404 });
  }

  return NextResponse.json({ version });
}
