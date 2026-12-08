import { credentialIdSchema } from "@flowforge/validation";

import { consumeCredentialWrite, json, requireCredentialAdmin } from "@/lib/server/credential-api";
import { deleteCredential } from "@/lib/server/repositories/credentials";

type RouteContext = { params: Promise<{ id: string }> };

/** ADMIN only. Published workflows that still reference the id fail closed at run time. */
export async function DELETE(_request: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  const { context, response } = await requireCredentialAdmin();
  if (response) return response;
  const limited = await consumeCredentialWrite(context.organizationId);
  if (limited) return limited;
  if (!credentialIdSchema.safeParse(id).success) return json({ error: "Credential not found." }, 404);
  const deleted = await deleteCredential(context.organizationId, id);
  if (!deleted) return json({ error: "Credential not found." }, 404);
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
