import { NextRequest, NextResponse } from "next/server";
import { z } from "@flowforge/validation";

import {
  requireApiOrganizationContext,
  requireApiPermission,
} from "@/lib/server/authorization";
import { publishWorkflowVersion } from "@/lib/server/repositories/workflows";

const bodySchema = z.object({
  revision: z.number().int().positive().optional(),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const resolved = await params;
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(context, "workflow:publish");
  if (permissionDenied) return permissionDenied;

  const body = await request.json().catch(() => ({}));
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation failed.", issues: parsed.error.issues }, { status: 400 });
  }

  const result = await publishWorkflowVersion(
    context.organizationId,
    resolved.id,
    parsed.data.revision,
    context.userId,
  );

  if (!result.ok) {
    if (result.reason === "not_found") {
      return NextResponse.json({ error: "Workflow not found." }, { status: 404 });
    }
    if (result.reason === "conflict") {
      return NextResponse.json(
        { error: "Draft revision conflict. Reload and retry.", currentRevision: result.currentRevision },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: "Workflow cannot be published: the draft must validate successfully and contain an exactly one valid Manual Trigger." },
      { status: 422 },
    );
  }

  return NextResponse.json(
    {
      workflowId: resolved.id,
      version: result.version,
      publishedVersionId: result.publishedVersionId,
      publishedAt: result.publishedAt,
    },
    { status: 201 },
  );
}
