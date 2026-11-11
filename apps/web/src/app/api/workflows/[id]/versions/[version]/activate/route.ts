import { NextRequest, NextResponse } from "next/server";
import { z } from "@flowforge/validation";

import { requireApiOrganizationContext, requireApiPermission } from "@/lib/server/authorization";
import { activateWorkflowVersion } from "@/lib/server/repositories/workflows";

const paramsSchema = z.object({
  id: z.string().uuid(),
  version: z.coerce.number().int().positive(),
});
const bodySchema = z.object({ expectedActiveVersionId: z.string().uuid().nullable() });
type RouteContext = { params: Promise<{ id: string; version: string }> };

export async function POST(request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  const parsedParams = paramsSchema.safeParse(await params);
  if (!parsedParams.success) {
    return NextResponse.json({ error: "Invalid workflow or version." }, { status: 400 });
  }

  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;
  const denied = await requireApiPermission(context, "workflow:publish");
  if (denied) return denied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsedBody = bodySchema.safeParse(body);
  if (!parsedBody.success) {
    return NextResponse.json({ error: "The expected active version is required." }, { status: 400 });
  }

  const result = await activateWorkflowVersion(
    context.organizationId,
    parsedParams.data.id,
    parsedParams.data.version,
    parsedBody.data.expectedActiveVersionId,
  );
  if (!result.ok) {
    if (result.reason === "not_found") {
      return NextResponse.json({ error: "Workflow version not found." }, { status: 404 });
    }
    return NextResponse.json({ error: "The active version changed. Refresh history and retry.", activeVersionId: result.activeVersionId }, { status: 409 });
  }
  return NextResponse.json({ activeVersionId: result.activeVersionId });
}
