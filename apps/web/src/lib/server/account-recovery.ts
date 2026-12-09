import { after } from "next/server";
import { db } from "@flowforge/db";

import { appUrl } from "@/lib/server/app-origin";
import { consumeAuthToken, issueAuthToken, voidAuthTokens } from "@/lib/server/auth-tokens";
import { sendPasswordResetEmail, sendVerificationEmail } from "@/lib/server/email/auth-emails";
import { hashPassword } from "@/lib/server/password";

/**
 * Phase 6D: email verification and password reset.
 *
 * Every public outcome is coarse on purpose: callers learn "done" or "invalid
 * or expired link", never whether an address has an account. Emails are sent
 * after the token row commits; a delivery failure leaves a valid token that
 * the user can replace by asking again.
 */

/** Send (or re-send) a verification link. No-op for verified or unknown users. */
export async function sendEmailVerification(userId: string): Promise<"sent" | "already_verified" | "failed"> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true, emailVerifiedAt: true } });
  if (!user) return "failed";
  if (user.emailVerifiedAt) return "already_verified";
  const { token } = await issueAuthToken({ userId: user.id, email: user.email, purpose: "EMAIL_VERIFICATION" });
  const delivery = await sendVerificationEmail(user.email, appUrl("/verify-email", { token }));
  return delivery.ok ? "sent" : "failed";
}

/** Send the first verification link after the current response finishes. */
export function queueVerificationEmail(userId: string): void {
  after(async () => {
    try {
      const outcome = await sendEmailVerification(userId);
      if (outcome === "failed") console.error("[auth] verification email delivery failed.");
    } catch {
      console.error("[auth] verification email failed.");
    }
  });
}

/**
 * Start a reset for an address. Unknown addresses and accounts without a
 * password do nothing, so callers must answer identically either way.
 */
export async function requestPasswordReset(email: string): Promise<void> {
  const user = await db.user.findUnique({ where: { email }, select: { id: true, email: true, passwordHash: true } });
  if (!user?.passwordHash) return;
  const { token } = await issueAuthToken({ userId: user.id, email: user.email, purpose: "PASSWORD_RESET" });
  const delivery = await sendPasswordResetEmail(user.email, appUrl("/reset-password", { token }));
  // Never log the address or link.
  if (!delivery.ok) console.error("[auth] password reset email delivery failed.");
}

/** Mark the mailbox proven. Idempotent; keeps the first verification time. */
export async function confirmEmailVerification(rawToken: unknown): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const consumed = await consumeAuthToken(tx, rawToken, "EMAIL_VERIFICATION");
    if (!consumed) return false;
    await tx.$executeRaw`UPDATE "User" SET "emailVerifiedAt" = COALESCE("emailVerifiedAt", now()), "updatedAt" = now()
      WHERE "id" = ${consumed.userId} AND "email" = ${consumed.email}`;
    return true;
  });
}

/**
 * Set a new password from a reset link. On success every existing session
 * ends (sessionVersion bump), every other reset link dies, and the address
 * counts as verified because the link was read from that mailbox.
 */
/** Rolls the transaction back (token stays unused) if the account changed underneath. */
class ResetTargetChanged extends Error {}

export async function resetPasswordWithToken(rawToken: unknown, newPassword: string): Promise<boolean> {
  const passwordHash = await hashPassword(newPassword);
  try {
    return await db.$transaction(async (tx) => {
      const consumed = await consumeAuthToken(tx, rawToken, "PASSWORD_RESET");
      if (!consumed) return false;
      const updated = await tx.$executeRaw`UPDATE "User" SET "passwordHash" = ${passwordHash},
        "emailVerifiedAt" = COALESCE("emailVerifiedAt", now()),
        "sessionVersion" = "sessionVersion" + 1, "updatedAt" = now()
        WHERE "id" = ${consumed.userId} AND "email" = ${consumed.email}`;
      if (updated !== 1) throw new ResetTargetChanged();
      await voidAuthTokens(tx, consumed.userId, "PASSWORD_RESET");
      return true;
    });
  } catch (error) {
    if (error instanceof ResetTargetChanged) return false;
    throw error;
  }
}
