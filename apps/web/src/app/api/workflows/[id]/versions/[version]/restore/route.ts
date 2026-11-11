import { NextRequest, NextResponse } from "next/server";
import { z } from "@flowforge/validation";

import { requireApiOrganizationContext, requireApiPermission } from "@/lib/server/authorization";
import { restoreWorkflowVersion } from "@/lib/server/repositories/workflows";

const paramsSchema = z.object({
  id: z.string().uuid(),
  version: z.coerce.number().int().positive(),
});
const bodySchema = z.object({ revision: z.number().int().nonnegative() });
type RouteContext = { params: Promise<{ id: string; version: string }> };

export async function POST(request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  const parsedParams = paramsSchema.safeParse(await params);
  if (!parsedParams.success) {
    return NextResponse.json({ error: "Invalid workflow or version." }, { status: 400 });
  }

  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;
  const denied = await requireApiPermission(context, "workflow:write");
  if (denied) return denied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsedBody = bodySchema.safeParse(body);
  if (!parsedBody.success) {
    return NextResponse.json({ error: "A draft revision is required." }, { status: 400 });
  }

  const result = await restoreWorkflowVersion(
    context.organizationId,
    parsedParams.data.id,
    parsedParams.data.version,
    parsedBody.data.revision,
    context.userId,
  );
  if (!result.ok) {
    if (result.reason === "not_found") {
      return NextResponse.json({ error: "Workflow version not found." }, { status: 404 });
    }
    if (result.reason === "conflict") {
      return NextResponse.json({ error: "Draft revision conflict. Reload and retry.", currentRevision: result.currentRevision }, { status: 409 });
    }
    return NextResponse.json({ error: "This published version cannot be restored." }, { status: 422 });
  }
  return NextResponse.json({ revision: result.draft.revision, draft: result.draft.content });
}
