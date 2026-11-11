import { NextRequest, NextResponse } from "next/server";
import { z } from "@flowforge/validation";

import {
  requireApiOrganizationContext,
  requireApiPermission,
} from "@/lib/server/authorization";
import { db } from "@flowforge/db";

const updateSchema = z.object({
  name: z.string().trim().min(1).max(80),
});

export async function GET(): Promise<NextResponse> {
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(context, "organization:read");
  if (permissionDenied) return permissionDenied;

  const organization = await db.organization.findUnique({
    where: { id: context.organizationId },
    select: { id: true, name: true, createdAt: true, updatedAt: true },
  });
  if (!organization) {
    return NextResponse.json({ error: "Organization not found." }, { status: 404 });
  }
  return NextResponse.json({ organization });
}

export async function PATCH(request: NextRequest): Promise<NextResponse> {
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(context, "organization:manage");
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

  const organization = await db.organization.update({
    where: { id: context.organizationId },
    data: { name: parsed.data.name },
    select: { id: true, name: true, updatedAt: true },
  });
  return NextResponse.json({ organization });
}
