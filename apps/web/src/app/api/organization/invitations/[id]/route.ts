import { NextResponse } from "next/server";

import {
  requireApiOrganizationContext,
  requireApiPermission,
} from "@/lib/server/authorization";
import { revokeOrganizationInvitation } from "@/lib/server/repositories/organizations";

type RouteContext = { params: Promise<{ id: string }> };

export async function DELETE(
  _request: Request,
  { params }: RouteContext,
): Promise<NextResponse> {
  const resolved = await params;
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(
    context,
    "organization:manage",
  );
  if (permissionDenied) return permissionDenied;

  const result = await revokeOrganizationInvitation(
    context.organizationId,
    resolved.id,
  );
  if (!result.ok) {
    return NextResponse.json({ error: "Invitation not found." }, { status: 404 });
  }

  return new NextResponse(null, { status: 204 });
}
