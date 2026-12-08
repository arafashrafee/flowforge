import { NextResponse } from "next/server";
import type { ZodError } from "@flowforge/validation";

import { requireApiOrganizationContext, requireApiPermission, type OrganizationContext } from "@/lib/server/authorization";
import { isCredentialVaultError } from "@/lib/server/credential-vault";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/server/rate-limit";

/**
 * Shared guards for /api/organization/credentials (Phase 6B). Responses carry
 * metadata or static messages only: never the request body, plaintext,
 * ciphertext, Zod input echoes or driver errors.
 */
export const NO_STORE = { "cache-control": "no-store" } as const;

export function json(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function requireCredentialAdmin(): Promise<
  { context: OrganizationContext; response: null } | { context: null; response: Response }
> {
  const { context, response } = await requireApiOrganizationContext();
  if (response) return { context: null, response };
  const denied = await requireApiPermission(context, "credential:manage");
  if (denied) return { context: null, response: denied };
  return { context, response: null };
}

export async function consumeCredentialWrite(organizationId: string): Promise<Response | null> {
  const rate = await consumeRateLimit("credentialWrite", `org:${organizationId}`);
  return rate.allowed ? null : rateLimitedResponse(rate.retryAfterSeconds);
}

/** JSON-only bodies force a CORS preflight for cross-site callers. */
export async function readJsonBody(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  const type = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (type !== "application/json") {
    return { ok: false, response: json({ error: "Content-Type must be application/json." }, 415) };
  }
  try {
    return { ok: true, body: await request.json() };
  } catch {
    return { ok: false, response: json({ error: "Invalid JSON body." }, 400) };
  }
}

export function validationFailed(error: ZodError): Response {
  // Paths and our static messages only; never the received values.
  const issues = error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
  return json({ error: "Validation failed.", issues }, 400);
}

/** Vault configuration errors are operator problems: fail closed with a static 503. */
export function vaultFailure(error: unknown): Response {
  if (isCredentialVaultError(error)) {
    console.error("[credentials] vault unavailable:", error.code);
    return json({ error: "Credential vault is unavailable." }, 503);
  }
  throw error;
}
