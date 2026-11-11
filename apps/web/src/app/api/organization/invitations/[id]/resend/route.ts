import { NextRequest, NextResponse } from "next/server";

import {
  requireApiOrganizationContext,
  requireApiPermission,
} from "@/lib/server/authorization";
import {
  consumeRateLimit,
  rateLimitedResponse,
} from "@/lib/server/rate-limit";
import { db } from "@flowforge/db";
import { sendOrganizationInvitationEmail } from "@/lib/server/email/invitations";
import { resendOrganizationInvitation } from "@/lib/server/repositories/organizations";
import { isLocalInvitationDevelopmentMode } from "@/lib/server/invitations";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(
  _request: NextRequest,
  { params }: RouteContext,
): Promise<Response> {
  const resolved = await params;
  const { context, response } = await requireApiOrganizationContext();
  if (response) return response;

  const permissionDenied = await requireApiPermission(context, "organization:manage");
  if (permissionDenied) return permissionDenied;

  const rate = await consumeRateLimit("inviteResend", `org:${context.organizationId}`);
  if (!rate.allowed) return rateLimitedResponse(rate.retryAfterSeconds);

  const result = await resendOrganizationInvitation(
    context.organizationId,
    resolved.id,
  );
  if (!result.ok) {
    const error = "Invitation not found.";
    return NextResponse.json({ error }, { status: 404 });
  }

  const organization = await db.organization.findUnique({
    where: { id: context.organizationId },
    select: { name: true },
  });

  const appUrl =
    process.env.AUTH_URL ?? new URL(_request.url).origin ?? "http://localhost:3000";
  const inviteUrl = `${new URL(appUrl).origin}/invitations/accept?token=${encodeURIComponent(result.inviteToken)}`;

  const delivery = await sendOrganizationInvitationEmail({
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
    emailSent: delivery.ok,
  };
  if (!delivery.ok) payload.emailError = delivery.error;

  if (isLocalInvitationDevelopmentMode()) {
    payload.inviteUrl = inviteUrl;
    payload.token = result.inviteToken;
  }

  return NextResponse.json(payload, { status: 200 });
}
