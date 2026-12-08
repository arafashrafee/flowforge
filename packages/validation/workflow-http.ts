import { z } from "zod";

export const MAX_HTTP_TARGET_BYTES = 2048;
export const MAX_HTTP_ALLOWED_TARGETS = 20;

/** Syntax only. Authorization and connection-time IP checks belong to the worker policy. */
function canonicalTarget(raw: string): string {
  if (raw.length > 2048 || new TextEncoder().encode(raw).length > MAX_HTTP_TARGET_BYTES ||
    /[\s\p{Cc}\p{Cf}\\]/u.test(raw) || !/^https?:\/\//i.test(raw) || /[?#]/.test(raw) ||
    /%(?![\da-f]{2})/i.test(raw)) throw new Error("INVALID_HTTP_TARGET");
  const authority = raw.slice(raw.indexOf("://") + 3).split("/")[0]!;
  if (!authority || authority.endsWith(":") || /[@%]/.test(authority)) throw new Error("INVALID_HTTP_TARGET");
  const target = new URL(raw);
  const host = target.hostname;
  const labels = host.split(".");
  const decodedPath = decodeURIComponent(target.pathname);
  if (target.username || target.password || target.port || host.length > 253 || labels.length < 2 ||
    labels.every((label) => /^\d+$/.test(label)) ||
    labels.some((label) => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label)) ||
    /[\s\p{Cc}\p{Cf}\\{}*?#]/u.test(decodedPath) ||
    ["localhost", "local", "internal", "test", "invalid", "onion", "home.arpa"].some((suffix) => host === suffix || host.endsWith(`.${suffix}`)) ||
    ["metadata.google", "instance-data.ec2.internal"].includes(host)) throw new Error("INVALID_HTTP_TARGET");
  const canonical = target.href;
  if (new TextEncoder().encode(canonical).length > MAX_HTTP_TARGET_BYTES) throw new Error("INVALID_HTTP_TARGET");
  return canonical;
}

export const httpTargetUrlSchema = z.string().max(2048).transform((raw, ctx) => {
  try { return canonicalTarget(raw); }
  catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid public HTTP target URL." });
    return z.NEVER;
  }
});

/** Separate from the legacy draft schema: never silently reinterpret published configuration. */
export const httpExecutionRequestSchema = z.object({
  kind: z.literal("httpRequest"),
  method: z.literal("GET"),
  url: httpTargetUrlSchema,
  headers: z.array(z.never()).max(0),
  body: z.literal(""),
  /** Credential id only. The worker resolves it under the execution's tenant. */
  credentialId: z.string().uuid().optional(),
}).strict();
export type HttpExecutionRequest = z.infer<typeof httpExecutionRequestSchema>;

/** Operator input, not a tenant request field. Missing means disabled; malformed never means allow-all. */
export const httpAllowedTargetsEnvironmentSchema = z.string().max(50000).optional().transform((raw, ctx): unknown => {
  if (raw === undefined) return [];
  try { return JSON.parse(raw) as unknown; }
  catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid HTTP target policy configuration." });
    return z.NEVER;
  }
}).pipe(z.array(httpTargetUrlSchema).max(MAX_HTTP_ALLOWED_TARGETS));
