import { NextResponse } from "next/server";

import { requireApiOrganizationContext, requireApiPermission } from "@/lib/server/authorization";
import { listOrganizationMembers } from "@/lib/server/repositories/organizations";

export async function GET(): Promise<NextResponse> {
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(context, "organization:read");
  if (permissionDenied) return permissionDenied;

  const members = await listOrganizationMembers(context.organizationId);
  return NextResponse.json({ members });
}
