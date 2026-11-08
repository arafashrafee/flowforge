import { auth } from "@/auth";
import { db } from "@flowforge/db";
import { hashInvitationToken } from "@/lib/server/repositories/organizations";
import { AcceptInvitationForm } from "./accept-invitation-form";

export const metadata = {
  title: "Accept invitation",
  referrer: "no-referrer",
};

export const instant = false;

type PageProps = {
  searchParams: Promise<{ token?: string | string[] }>;
};

import { connection } from "next/server";

export default async function AcceptInvitationPage({ searchParams }: PageProps) {
  await connection();
  const resolved = await searchParams;
  const rawToken =
    typeof resolved.token === "string" ? resolved.token : "";

  const session = await auth();
  const currentUser = session?.user?.id
    ? await db.user.findUnique({
        where: { id: session.user.id },
        select: { id: true, email: true, name: true },
      })
    : null;

  const tokenHash = rawToken ? hashInvitationToken(rawToken) : null;
  const invitation = tokenHash
    ? await db.organizationInvitation.findUnique({
        where: { tokenHash },
        select: {
          id: true,
          email: true,
          role: true,
          status: true,
          expiresAt: true,
          organization: { select: { id: true, name: true } },
        },
      })
    : null;

  const now = new Date();
  const valid =
    !!invitation && invitation.status === "PENDING" && invitation.expiresAt > now;

  const emailMatches =
    !!currentUser && !!valid && currentUser.email.toLowerCase().trim() === invitation.email.toLowerCase().trim();

  const safeToken = valid && !currentUser ? rawToken : rawToken;

  return (
    <AcceptInvitationForm
      token={safeToken}
      currentUserEmail={currentUser?.email ?? null}
      invitation={
        valid
          ? {
              email: invitation.email,
              organizationName: invitation.organization.name,
              role: invitation.role,
              expiresAt: invitation.expiresAt.toISOString(),
            }
          : null
      }
      emailMatches={emailMatches}
      requiresSignIn={!currentUser}
    />
  );
}
