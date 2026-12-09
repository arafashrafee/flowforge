import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { db } from "@flowforge/db";
import {
  findCurrentOrganizationContext as findCurrentContext,
} from "@/lib/server/auth-service";
import type { UserRole } from "@flowforge/db";
import { roleHasPermission, type Permission } from "@/lib/server/permissions";
import { connection, NextResponse } from "next/server";

export type OrganizationContext = {
  userId: string;
  organizationId: string;
  role: UserRole;
};

/**
 * Live organization context resolved from the database. The function never
 * trusts client-submitted organization ids or JWT claims: it starts from the
 * verified Auth.js session id and then loads the matching membership row.
 */
export async function getCurrentOrganizationContext(requireActiveWorkspace = false): Promise<OrganizationContext | null> {
  // Runtime prefetch can resolve headers before Auth.js generates CSRF randomness.
  // Wait for an actual request before entering the third-party session reader.
  await connection();
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return null;
  return findCurrentContext(userId, requireActiveWorkspace);
}

export async function requireOrganizationMembership(): Promise<OrganizationContext> {
  const context = await getCurrentOrganizationContext();
  if (!context) redirect("/workspace-unavailable");
  return context;
}

export async function requireOrganizationPermission(
  permission: Permission,
): Promise<OrganizationContext> {
  const context = await requireOrganizationMembership();
  if (!roleHasPermission(context.role, permission)) {
    // Keep the redirect target generic; do not reveal why access failed.
    redirect("/");
  }
  return context;
}

/** API-facing variant that returns JSON responses instead of redirects. */
export async function requireApiOrganizationContext(options?: { requireActiveWorkspace?: boolean }): Promise<
  | { context: OrganizationContext; response: null }
  | { context: null; response: NextResponse }
> {
  const context = await getCurrentOrganizationContext(options?.requireActiveWorkspace);
  if (!context) {
    return {
      context: null,
      response: NextResponse.json({ error: "Authentication required." }, { status: 401 }),
    };
  }
  return { context, response: null };
}

/**
 * Actions that mail other people (invitations) need a proven mailbox, so an
 * unverified account cannot use FlowForge to send mail to arbitrary addresses.
 */
export async function requireApiVerifiedEmail(context: OrganizationContext): Promise<NextResponse | null> {
  const user = await db.user.findUnique({ where: { id: context.userId }, select: { emailVerifiedAt: true } });
  if (user?.emailVerifiedAt) return null;
  return NextResponse.json(
    { error: "Confirm your email address before inviting teammates.", code: "EMAIL_UNVERIFIED" },
    { status: 403 },
  );
}

export async function requireApiPermission(
  context: OrganizationContext,
  permission: Permission,
): Promise<NextResponse | null> {
  if (!roleHasPermission(context.role, permission)) {
    return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  }
  return null;
}
