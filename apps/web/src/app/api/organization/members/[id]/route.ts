import { NextResponse } from "next/server";
import { z } from "@flowforge/validation";

import {
  requireApiOrganizationContext,
  requireApiPermission,
} from "@/lib/server/authorization";
import {
  removeMember,
  updateMemberRole,
} from "@/lib/server/repositories/organizations";

const roleSchema = z.object({
  role: z.enum(["ADMIN", "MEMBER"]),
});

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: RouteContext): Promise<NextResponse> {
  const resolved = await params;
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

  const parsed = roleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed.", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const result = await updateMemberRole(
    context.organizationId,
    resolved.id,
    parsed.data.role,
    context.userId,
  );

  if (!result.ok) {
    const status =
      result.reason === "not_found"
        ? 404
        : result.reason === "last_admin"
          ? 409
          : 403;
    const error =
      result.reason === "not_found"
        ? "Member not found."
        : result.reason === "self"
          ? "You cannot change your own role."
          : result.reason === "last_admin"
            ? "The last administrator cannot be changed."
            : "Forbidden.";
    return NextResponse.json({ error }, { status });
  }

  return NextResponse.json({ ok: true });
}

export async function DELETE(_request: Request, { params }: RouteContext): Promise<NextResponse> {
  const resolved = await params;
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(context, "organization:manage");
  if (permissionDenied) return permissionDenied;

  const result = await removeMember(
    context.organizationId,
    resolved.id,
    context.userId,
  );

  if (!result.ok) {
    const status =
      result.reason === "not_found"
        ? 404
        : result.reason === "last_admin"
          ? 409
          : 403;
    const error =
      result.reason === "not_found"
        ? "Member not found."
        : result.reason === "self"
          ? "You cannot remove yourself."
          : result.reason === "last_admin"
            ? "The last administrator cannot be removed."
            : "Forbidden.";
    return NextResponse.json({ error }, { status });
  }

  return new NextResponse(null, { status: 204 });
}
