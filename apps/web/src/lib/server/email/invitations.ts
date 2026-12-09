import {
  sendTransactionalEmail,
  type EmailDeliveryResult,
} from "@/lib/server/email/mailer";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildInvitationEmail(input: {
  organizationName: string;
  role: "ADMIN" | "MEMBER";
  acceptUrl: string;
  expiresAt: Date;
}): {
  subject: string;
  text: string;
  html: string;
} {
  const organizationName = escapeHtml(input.organizationName);
  const roleLabel = input.role === "ADMIN" ? "Admin" : "Member";
  const expiresLabel = input.expiresAt.toUTCString();
  const acceptUrl = escapeHtml(input.acceptUrl);

  return {
    subject: `Invitation to join ${input.organizationName} on FlowForge`,
    text: [
      `You have been invited to join ${input.organizationName} on FlowForge.`,
      "",
      `Role: ${roleLabel}`,
      `Expires: ${expiresLabel}`,
      "",
      `Accept your invitation: ${input.acceptUrl}`,
      "",
      "This link expires automatically and is for one use only.",
    ].join("\n"),
    html: `<!doctype html>
<html lang="en">
  <body style="margin:0;background:#f5f5f4;font-family:Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1c1917;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:24px;overflow:hidden;">
            <tr>
              <td style="padding:32px;">
                <p style="margin:0 0 8px;font-size:12px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#78716c;">FlowForge</p>
                <h1 style="margin:0 0 12px;font-size:24px;line-height:1.25;color:#111827;">You have been invited to join ${organizationName}</h1>
                <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#4b5563;">
                  A FlowForge administrator invited you as a <strong>${roleLabel}</strong>. Review the invitation and choose whether to join the workspace.
                </p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;border-collapse:collapse;">
                  <tr>
                    <td style="padding:12px 14px;border:1px solid #e7e5e4;border-radius:12px;">
                      <span style="display:block;font-size:12px;color:#78716c;">Role</span>
                      <span style="display:block;font-size:15px;font-weight:600;color:#111827;">${roleLabel}</span>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding-top:8px;">
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                        <tr>
                          <td style="padding:12px 14px;border:1px solid #e7e5e4;border-radius:12px;">
                            <span style="display:block;font-size:12px;color:#78716c;">Expires</span>
                            <span style="display:block;font-size:15px;font-weight:600;color:#111827;">${escapeHtml(expiresLabel)}</span>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
                <a href="${acceptUrl}" style="display:inline-block;border-radius:9999px;background:#111827;padding:12px 20px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">
                  Accept invitation
                </a>
                <p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#78716c;">
                  If the button does not work, paste this link into your browser:<br />
                  <span style="word-break:break-all;">${acceptUrl}</span>
                </p>
                <p style="margin:16px 0 0;font-size:11px;line-height:1.5;color:#a8a29e;">
                  This invitation expires automatically and can only be used once. Never forward this email to anyone else.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`,
  };
}

export async function sendOrganizationInvitationEmail(input: {
  to: string;
  organizationName: string;
  role: "ADMIN" | "MEMBER";
  acceptUrl: string;
  expiresAt: Date;
}): Promise<EmailDeliveryResult> {
  const email = buildInvitationEmail(input);
  return sendTransactionalEmail({
    to: input.to,
    subject: email.subject,
    text: email.text,
    html: email.html,
  });
}
