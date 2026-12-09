import { escapeHtml } from "@/lib/server/email/invitations";
import { sendTransactionalEmail, type EmailDeliveryResult } from "@/lib/server/email/mailer";

type Built = { subject: string; text: string; html: string };

function layout(heading: string, body: string, actionLabel: string, url: string, footer: string): string {
  const safeUrl = escapeHtml(url);
  return `<!doctype html>
<html lang="en">
  <body style="margin:0;background:#f5f5f4;font-family:Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c1917;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:24px;overflow:hidden;">
            <tr>
              <td style="padding:32px;">
                <p style="margin:0 0 8px;font-size:12px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#78716c;">FlowForge</p>
                <h1 style="margin:0 0 12px;font-size:24px;line-height:1.25;color:#111827;">${escapeHtml(heading)}</h1>
                <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#4b5563;">${escapeHtml(body)}</p>
                <a href="${safeUrl}" style="display:inline-block;border-radius:9999px;background:#111827;padding:12px 20px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">${escapeHtml(actionLabel)}</a>
                <p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#78716c;">
                  If the button does not work, paste this link into your browser:<br />
                  <span style="word-break:break-all;">${safeUrl}</span>
                </p>
                <p style="margin:16px 0 0;font-size:11px;line-height:1.5;color:#a8a29e;">${escapeHtml(footer)}</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

export function buildVerificationEmail(input: { verifyUrl: string }): Built {
  const footer = "This link expires in 24 hours and works once. If you did not create a FlowForge account, ignore this email.";
  return {
    subject: "Confirm your email for FlowForge",
    text: ["Confirm the email address for your FlowForge account:", "", input.verifyUrl, "", footer].join("\n"),
    html: layout("Confirm your email", "Confirm this address to finish setting up your FlowForge account.",
      "Confirm email", input.verifyUrl, footer),
  };
}

export function buildPasswordResetEmail(input: { resetUrl: string }): Built {
  const footer = "This link expires in 30 minutes and works once. If you did not ask to reset your password, ignore this email; your password stays the same.";
  return {
    subject: "Reset your FlowForge password",
    text: ["Someone asked to reset the password for your FlowForge account.", "", input.resetUrl, "", footer].join("\n"),
    html: layout("Reset your password", "Choose a new password for your FlowForge account. Resetting signs you out everywhere else.",
      "Choose a new password", input.resetUrl, footer),
  };
}

export async function sendVerificationEmail(to: string, verifyUrl: string): Promise<EmailDeliveryResult> {
  return sendTransactionalEmail({ to, ...buildVerificationEmail({ verifyUrl }) });
}

export async function sendPasswordResetEmail(to: string, resetUrl: string): Promise<EmailDeliveryResult> {
  return sendTransactionalEmail({ to, ...buildPasswordResetEmail({ resetUrl }) });
}
