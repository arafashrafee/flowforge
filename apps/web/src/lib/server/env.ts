import { z } from "@flowforge/validation";

/**
 * Server-side environment contract for the web app (Phase 1A scope).
 *
 * Validated lazily on first access so that:
 *  - unit tests (jsdom) never trigger validation, and
 *  - a missing variable fails loudly at the moment it is actually needed,
 *    with a message that names the fix.
 *
 * Secrets are read from `process.env` (populated by `next dev`/`next start`
 * from `.env.local` in the app directory — see `.env.example` at the repo
 * root for the documented contract). Never hardcode values here.
 */
const webEnvSchema = z.object({
  /** Prisma/Postgres connection string. */
  DATABASE_URL: z.string().url(),
  /** Redis for rate limiting (reuses the compose instance the worker uses). */
  REDIS_URL: z.string().url(),
  /** Auth.js JWT signing secret. 32+ bytes required (openssl rand -base64 32). */
  AUTH_SECRET: z.string().min(32),
  /**
   * Canonical origin (Phase 6D). Required in production: Auth.js trusts only
   * this host, the proxy refuses any other Host header, and every emailed
   * link is built from it.
   */
  AUTH_URL: z.string().url().optional(),
  /** SMTP configuration for transactional email (Mailpit locally). */
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().positive().optional(),
  SMTP_SECURE: z.enum(["true", "false"]).optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
}).superRefine((env, ctx) => {
  if (env.NODE_ENV === "production" && !env.AUTH_URL) {
    ctx.addIssue({ code: "custom", path: ["AUTH_URL"], message: "AUTH_URL is required in production." });
  }
});

export type WebEnv = z.infer<typeof webEnvSchema>;

let cached: WebEnv | null = null;

export function getWebEnv(): WebEnv {
  if (cached) return cached;

  const result = webEnvSchema.safeParse(process.env);
  if (!result.success) {
    const missing = result.error.issues
      .map((issue) => issue.path.join("."))
      .filter((path) => path.length > 0);
    throw new Error(
      `Invalid web environment (check your .env files): missing or invalid ${missing.join(", ")}. ` +
        "Generate an AUTH_SECRET with: openssl rand -base64 32",
    );
  }

  cached = result.data;
  return cached;
}
