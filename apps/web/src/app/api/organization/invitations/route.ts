import { NextRequest, NextResponse } from "next/server";
import { db } from "@flowforge/db";
import { z } from "@flowforge/validation";

import {
  requireApiOrganizationContext,
  requireApiPermission,
  requireApiVerifiedEmail,
} from "@/lib/server/authorization";
import { appUrl } from "@/lib/server/app-origin";
import {
  consumeRateLimit,
  rateLimitedResponse,
} from "@/lib/server/rate-limit";
import {
  createOrganizationInvitation,
  listOrganizationInvitations,
} from "@/lib/server/repositories/organizations";
import { sendOrganizationInvitationEmail } from "@/lib/server/email/invitations";
import { isLocalInvitationDevelopmentMode } from "@/lib/server/invitations";

const inviteSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .email("Enter a valid email address."),
  role: z.enum(["ADMIN", "MEMBER"]),
});

export async function GET(): Promise<NextResponse> {
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(
    context,
    "organization:manage",
  );
  if (permissionDenied) return permissionDenied;

  const invitations = await listOrganizationInvitations(context.organizationId);
  return NextResponse.json({ invitations });
}

export async function POST(request: NextRequest): Promise<Response> {
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(
    context,
    "organization:manage",
  );
  if (permissionDenied) return permissionDenied;

  const unverified = await requireApiVerifiedEmail(context);
  if (unverified) return unverified;

  const rate = await consumeRateLimit(
    "inviteCreate",
    `org:${context.organizationId}`,
  );
  if (!rate.allowed) return rateLimitedResponse(rate.retryAfterSeconds);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = inviteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Validation failed.", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const result = await createOrganizationInvitation(
    context.organizationId,
    context.userId,
    parsed.data.email,
    parsed.data.role,
    new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  );

  if (!result.ok) {
    const error =
      result.reason === "member_exists"
        ? "This email already belongs to the organization."
        : "An invitation is already pending for this email.";
    return NextResponse.json({ error }, { status: 409 });
  }

  const organization = await db.organization.findUnique({
    where: { id: context.organizationId },
    select: { name: true },
  });
  // Canonical origin only: never derived from the request's Host header.
  const inviteUrl = appUrl("/invitations/accept", { token: result.inviteToken });

  // Acceptance links are never persisted. They are sent once here and may also
  // be returned below only in non-production environments.
  const deliveryResult = await sendOrganizationInvitationEmail({
    to: result.invitation.email,
    organizationName: organization?.name ?? "FlowForge",
    role: result.invitation.role,
    acceptUrl: inviteUrl,
    expiresAt: result.invitation.expiresAt,
  });

  const payload: {
    invitation: unknown;
    inviteUrl?: string;
    token?: string;
    emailSent: boolean;
    emailError?: string;
  } = {
    invitation: result.invitation,
    emailSent: deliveryResult.ok,
  };
  if (!deliveryResult.ok) payload.emailError = deliveryResult.error;

  if (isLocalInvitationDevelopmentMode()) {
    payload.inviteUrl = inviteUrl;
    payload.token = result.inviteToken;
  }

  return NextResponse.json(payload, { status: 201 });
}
