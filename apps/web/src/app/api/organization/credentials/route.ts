import { createCredentialSchema } from "@flowforge/validation";

import {
  consumeCredentialWrite,
  json,
  readJsonBody,
  requireCredentialAdmin,
  validationFailed,
  vaultFailure,
} from "@/lib/server/credential-api";
import { createCredential, listCredentials } from "@/lib/server/repositories/credentials";

/** ADMIN only. Lists metadata; secrets are never returned. */
export async function GET(): Promise<Response> {
  const { context, response } = await requireCredentialAdmin();
  if (response) return response;
  return json({ credentials: await listCredentials(context.organizationId) });
}

/** ADMIN only. Plaintext is accepted once, sealed and never echoed. */
export async function POST(request: Request): Promise<Response> {
  const { context, response } = await requireCredentialAdmin();
  if (response) return response;
  const limited = await consumeCredentialWrite(context.organizationId);
  if (limited) return limited;
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = createCredentialSchema.safeParse(body.body);
  if (!parsed.success) return validationFailed(parsed.error);
  try {
    const result = await createCredential(context.organizationId, context.userId, parsed.data);
    if (!result.ok) return json({ error: "A credential with this name already exists." }, 409);
    return json({ credential: result.credential }, 201);
  } catch (error) {
    return vaultFailure(error);
  }
}
