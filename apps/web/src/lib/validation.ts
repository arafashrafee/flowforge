import { z } from "@flowforge/validation";

/**
 * Auth-related input schemas shared by the registration API route, the
 * server actions and (indirectly) the Credentials `authorize` callback.
 *
 * Keeping them here (instead of `@flowforge/validation`) keeps the web app's
 * UX-specific contracts co-located with their consumers — the shared package
 * stays the home of cross-app contracts.
 */

const EMAIL_MAX = 254;

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Email is required.")
  .max(EMAIL_MAX, "Email is too long.")
  .email("Enter a valid email address.");

export const emailFieldSchema = emailSchema;

/**
 * Password policy: length is the only rule we enforce on signup. Length beats
 * composition rules (OWASP Cheat Sheet) and keeps passphrases welcome.
 * 12–128 chosen for Argon2id (no bcrypt-style 72-byte truncation issue, but a
 * sane upper bound protects the hash call from ridiculous request bodies).
 */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`)
  .max(PASSWORD_MAX, `Use at most ${PASSWORD_MAX} characters.`);

const displayNameSchema = z
  .string()
  .trim()
  .max(80, "Name is too long.")
  .transform((value) => (value.length > 0 ? value : null));

export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  name: displayNameSchema.nullable().optional(),
});

export type RegisterInput = z.infer<typeof registerSchema>;

/** Login accepts any non-empty credentials — never reveal policy details. */
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Enter your password.").max(PASSWORD_MAX),
});

export type LoginInput = z.infer<typeof loginSchema>;

/** Flatten a Zod error into `{ field: message }` for form rendering. */
export function zodFieldErrors(error: z.ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "form";
    if (!(key in fieldErrors)) fieldErrors[key] = issue.message;
  }
  return fieldErrors;
}

/** First path segment of a root-relative path, or `""` (e.g. `/`, `/a`). */
function firstSegment(pathname: string): string {
  return pathname.slice(1).split(/[\\/]/, 1)[0] ?? "";
}

const BLOCKED_REDIRECT_ROOTS = new Set(["login", "signup", "api"]);

/**
 * Validate a user-supplied `from` redirect target exactly once, on the server.
 *
 * Accepts only root-relative URLs: no schemes, no `//host`, no `\\` escapes,
 * no control characters, and never an auth page itself (loop prevention) or
 * an API route. Anything suspicious falls back to `/` — never an error.
 */
export function parseSafeRedirect(input: unknown): string {
  if (typeof input !== "string") return "/";

  const value = input.trim();
  if (value.length === 0 || value.length > 2048) return "/";
  // Control characters (incl. \n) can smuggle header/URL parsing tricks.
  if (/[\u0000-\u001f\u007f]/.test(value)) return "/";
  // Root-relative only — also rejects `https://…`, `//host`, `/\host`.
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  // Backslashes can normalize into slashes (or worse) per-implementation.
  if (value.includes("\\")) return "/";

  if (BLOCKED_REDIRECT_ROOTS.has(firstSegment(value).toLowerCase())) return "/";

  return value;
}
