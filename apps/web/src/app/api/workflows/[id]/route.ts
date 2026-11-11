import { NextRequest, NextResponse } from "next/server";
import { z } from "@flowforge/validation";

import {
  requireApiOrganizationContext,
  requireApiPermission,
} from "@/lib/server/authorization";
import {
  deleteWorkflowForOrganization,
  findWorkflowForOrganization,
  saveWorkflowDraft,
  updateWorkflowForOrganization,
} from "@/lib/server/repositories/workflows";
import { workflowDraftPayloadSchema } from "@/lib/workflows/draft-schema";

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
  return NextResponse.json({
    workflow,
    draft: workflow.draft?.content ?? null,
    revision: workflow.draft?.revision ?? null,
  });
}

const updateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).optional().nullable(),
  })
  .refine((value) => value.name !== undefined || value.description !== undefined, {
    message: "At least one field is required.",
  });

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

  const draftBody = workflowDraftPayloadSchema.safeParse(body);
  if (!draftBody.success) {
    if (body && typeof body === "object" && !("draft" in body)) {
      const metadata = updateSchema.safeParse(body);
      if (metadata.success) {
        const workflow = await updateWorkflowForOrganization(
          context.organizationId,
          resolved.id,
          metadata.data,
        );
        if (!workflow) {
          return NextResponse.json({ error: "Workflow not found." }, { status: 404 });
        }
        return NextResponse.json({
          workflow,
          draft: workflow.draft?.content ?? null,
          revision: workflow.draft?.revision ?? null,
        });
      }
    }

    return NextResponse.json(
      { error: "Validation failed.", issues: draftBody.error.issues },
      { status: 400 },
    );
  }

  const { name, description, draft, revision } = draftBody.data;
  const hasDraftChange = draft !== undefined || revision !== undefined;
  const hasMetadataChange = name !== undefined || description !== undefined;

  if (!hasMetadataChange && !hasDraftChange) {
    return NextResponse.json({ error: "At least one field is required." }, { status: 400 });
  }

  if (draft !== undefined) {
    const serialized = JSON.stringify(draft);
    if (serialized.length > 2_000_000) {
      return NextResponse.json({ error: "Workflow draft is too large." }, { status: 413 });
    }
  }

  const result = await saveWorkflowDraft(context.organizationId, resolved.id, {
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    ...((draft !== undefined || revision !== undefined) ? { draft: draft ?? { schemaVersion: 1, nodes: [], edges: [] }, revision } : {}),
  }, context.userId);

  if (!result.ok) {
    if (result.reason === "not_found") {
      return NextResponse.json({ error: "Workflow not found." }, { status: 404 });
    }
    return NextResponse.json(
      {
        error: "Draft revision conflict. Reload and retry.",
        currentRevision: result.currentRevision,
      },
      { status: 409 },
    );
  }

  const workflow = result.workflow;
  return NextResponse.json({
    workflow,
    draft: workflow.draft?.content ?? result.draft?.content ?? null,
    revision: result.draft?.revision ?? workflow.draft?.revision ?? null,
  });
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