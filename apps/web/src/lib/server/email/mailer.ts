import nodemailer from "nodemailer";
import { z } from "@flowforge/validation";

const emailSettingsSchema = z.object({
  SMTP_HOST: z.string().trim().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().positive().optional(),
  SMTP_SECURE: z.enum(["true", "false"]).optional(),
  SMTP_USER: z.string().trim().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.string().trim().optional(),
});

export type TransactionalEmail = {
  to: string;
  subject: string;
  text: string;
  html: string;
  from?: string;
};

export type EmailDeliveryResult =
  | { ok: true }
  | { ok: false; error: string };

function readEmailSettings() {
  const parsed = emailSettingsSchema.safeParse(process.env);
  const settings = parsed.success ? parsed.data : {};

  return {
    host: settings.SMTP_HOST ?? "localhost",
    port: settings.SMTP_PORT ?? 1025,
    secure: settings.SMTP_SECURE === "true",
    user: settings.SMTP_USER,
    password: settings.SMTP_PASSWORD,
    from: settings.SMTP_FROM ?? '"FlowForge Invitations" <invitations@flowforge.local>',
  };
}

/**
 * Minimal Nodemailer-backed transactional email abstraction. Callers use
 * `sendTransactionalEmail`; SMTP is never referenced outside this module.
 */
export async function sendTransactionalEmail(
  input: TransactionalEmail,
): Promise<EmailDeliveryResult> {
  const settings = readEmailSettings();
  const production = process.env.NODE_ENV === "production";

  if (production) {
    const missing: string[] = [];
    if (!settings.host) missing.push("SMTP_HOST");
    if (!settings.port) missing.push("SMTP_PORT");
    if (!settings.from) missing.push("SMTP_FROM");
    if (!settings.user) missing.push("SMTP_USER");
    if (!settings.password) missing.push("SMTP_PASSWORD");
    if (process.env.SMTP_SECURE === undefined) missing.push("SMTP_SECURE");
    if (missing.length > 0) {
      return {
        ok: false,
        error: `SMTP delivery is not configured: missing ${missing.join(", ")}.`,
      };
    }

    if (
      settings.host === "smtp.resend.com" &&
      (settings.port !== 465 || !settings.secure || settings.user !== "resend")
    ) {
      return {
        ok: false,
        error:
          "SMTP delivery is not configured: Resend requires port 465, secure TLS, and username resend.",
      };
    }
  }

  const transporter = nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    auth:
      settings.user && settings.password
        ? { user: settings.user, pass: settings.password }
        : undefined,
  });

  try {
    await transporter.sendMail({
      from: input.from ?? settings.from,
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
      // Avoid preview-generated click-tracking URLs containing message bodies.
      disableUrlAccess: true,
    });
    return { ok: true };
  } catch (error) {
    // Never log recipients, subjects, or invitation URLs.
    console.error("[email] SMTP delivery failed.");
    return {
      ok: false,
      error: error instanceof Error ? error.message : "SMTP delivery failed.",
    };
  } finally {
    transporter.close();
  }
}
