import { credentialIdSchema, rotateCredentialSchema } from "@flowforge/validation";

import {
  consumeCredentialWrite,
  json,
  readJsonBody,
  requireCredentialAdmin,
  validationFailed,
  vaultFailure,
} from "@/lib/server/credential-api";
import { rotateCredentialSecret } from "@/lib/server/repositories/credentials";

type RouteContext = { params: Promise<{ id: string }> };

/** ADMIN only. Replaces the secret; the response carries metadata only. */
export async function POST(request: Request, { params }: RouteContext): Promise<Response> {
  const { id } = await params;
  const { context, response } = await requireCredentialAdmin();
  if (response) return response;
  const limited = await consumeCredentialWrite(context.organizationId);
  if (limited) return limited;
  if (!credentialIdSchema.safeParse(id).success) return json({ error: "Credential not found." }, 404);
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = rotateCredentialSchema.safeParse(body.body);
  if (!parsed.success) return validationFailed(parsed.error);
  try {
    const result = await rotateCredentialSecret(context.organizationId, id, parsed.data.secret);
    if (!result.ok) return json({ error: "Credential not found." }, 404);
    return json({ credential: result.credential });
  } catch (error) {
    return vaultFailure(error);
  }
}
