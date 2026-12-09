"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";

import {
  confirmEmailVerification,
  requestPasswordReset,
  resetPasswordWithToken,
  sendEmailVerification,
} from "@/lib/server/account-recovery";
import { getRequestClientIp } from "@/lib/server/client-ip.mjs";
import { AUTH_LIMIT_UNAVAILABLE, consumeRateLimit } from "@/lib/server/rate-limit";
import { getCurrentUser } from "@/lib/server/session";
import { emailFieldSchema, passwordSchema, zodFieldErrors } from "@/lib/validation";
import { z } from "@flowforge/validation";

/**
 * Phase 6D account recovery and verification actions.
 *
 * Answers never reveal whether an address has an account: a reset request
 * always reports "check your inbox", and the lookup plus email send run after
 * the response (`after`) so response time does not differ either.
 */

export type AccountFormState = {
  done?: boolean;
  message?: string;
  error?: string;
  fieldErrors?: Record<string, string>;
};

const TOO_MANY = "Too many attempts. Please wait a few minutes and try again.";
const INVALID_LINK = "This link is invalid or has expired. Request a new one.";
const RESET_SENT = "If an account uses that address, we sent a link to reset its password. It expires in 30 minutes.";

export async function requestPasswordResetAction(_state: AccountFormState, formData: FormData): Promise<AccountFormState> {
  const parsed = z.object({ email: emailFieldSchema }).safeParse({ email: formData.get("email") ?? "" });
  if (!parsed.success) return { fieldErrors: zodFieldErrors(parsed.error) };

  const ipLimit = await consumeRateLimit("passwordResetIp", getRequestClientIp());
  if (!ipLimit.allowed) return { error: ipLimit.unavailable ? AUTH_LIMIT_UNAVAILABLE : TOO_MANY };

  // Per-address cap: silently stop mailing, but answer exactly as on success.
  const emailLimit = await consumeRateLimit("passwordResetEmail", parsed.data.email);
  if (emailLimit.allowed) {
    const email = parsed.data.email;
    after(async () => {
      try { await requestPasswordReset(email); }
      catch { console.error("[auth] password reset request failed."); }
    });
  }
  return { done: true, message: RESET_SENT };
}

const resetSchema = z.object({
  password: passwordSchema,
  confirmPassword: z.string(),
}).refine((value) => value.password === value.confirmPassword, {
  path: ["confirmPassword"],
  message: "Passwords do not match.",
});

export async function resetPasswordAction(_state: AccountFormState, formData: FormData): Promise<AccountFormState> {
  const parsed = resetSchema.safeParse({
    password: formData.get("password") ?? "",
    confirmPassword: formData.get("confirmPassword") ?? "",
  });
  if (!parsed.success) return { fieldErrors: zodFieldErrors(parsed.error) };

  const ipLimit = await consumeRateLimit("authTokenIp", getRequestClientIp());
  if (!ipLimit.allowed) return { error: ipLimit.unavailable ? AUTH_LIMIT_UNAVAILABLE : TOO_MANY };

  const ok = await resetPasswordWithToken(formData.get("token"), parsed.data.password);
  if (!ok) return { error: INVALID_LINK };
  redirect("/login?reset=1");
}

export async function confirmEmailAction(_state: AccountFormState, formData: FormData): Promise<AccountFormState> {
  const ipLimit = await consumeRateLimit("authTokenIp", getRequestClientIp());
  if (!ipLimit.allowed) return { error: ipLimit.unavailable ? AUTH_LIMIT_UNAVAILABLE : TOO_MANY };
  const ok = await confirmEmailVerification(formData.get("token"));
  return ok ? { done: true, message: "Your email is confirmed." } : { error: INVALID_LINK };
}

export async function resendVerificationAction(): Promise<AccountFormState> {
  const user = await getCurrentUser();
  if (!user) return { error: "Sign in again to continue." };
  if (user.emailVerified) return { done: true, message: "Your email is already confirmed." };
  const limit = await consumeRateLimit("verificationResend", `user:${user.id}`);
  if (!limit.allowed) return { error: limit.unavailable ? AUTH_LIMIT_UNAVAILABLE : TOO_MANY };
  const outcome = await sendEmailVerification(user.id);
  if (outcome === "failed") return { error: "We could not send the email. Please try again later." };
  return { done: true, message: `We sent a new confirmation link to ${user.email}.` };
}
