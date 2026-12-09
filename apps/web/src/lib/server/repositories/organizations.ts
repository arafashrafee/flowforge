import { createHash, randomBytes } from "node:crypto";

import { db } from "@flowforge/db";

export type OrganizationRecord = {
  id: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
};

export type OrganizationMemberRecord = {
  id: string;
  role: "ADMIN" | "MEMBER";
  createdAt: Date;
  user: { id: string; name: string | null; email: string };
};

export type OrganizationInvitationRecord = {
  id: string;
  organizationId: string;
  email: string;
  role: "ADMIN" | "MEMBER";
  status: "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";
  createdById: string | null;
  tokenHash: string | null;
  expiresAt: Date;
  acceptedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type MembershipMutationResult =
  | { ok: true; reason?: never }
  | {
      ok: false;
      reason: "not_found" | "self" | "last_admin";
    };

export type InvitationMutationResult =
  | { ok: true; invitation: OrganizationInvitationRecord }
  | {
      ok: false;
      reason: "duplicate" | "member_exists" | "not_found" | "forbidden";
    };

export async function findOrganizationById(
  organizationId: string,
): Promise<OrganizationRecord | null> {
  return db.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, name: true, createdAt: true, updatedAt: true },
  });
}

export async function listOrganizationMembers(
  organizationId: string,
): Promise<OrganizationMemberRecord[]> {
  const rows = await db.organizationMember.findMany({
    where: { organizationId },
    orderBy: [{ createdAt: "asc" }],
    select: {
      id: true,
      role: true,
      createdAt: true,
      user: { select: { id: true, name: true, email: true } },
    },
  });

  return rows.map((row) => ({
    id: row.id,
    role: row.role,
    createdAt: row.createdAt,
    user: row.user,
  }));
}

export async function updateMemberRole(
  organizationId: string,
  membershipId: string,
  role: "ADMIN" | "MEMBER",
  actingUserId: string,
): Promise<MembershipMutationResult> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${organizationId})::bigint)`;

      const membership = await tx.organizationMember.findFirst({
        where: { id: membershipId, organizationId },
        select: { id: true, role: true, userId: true },
      });

      if (!membership) return { ok: false, reason: "not_found" };
      if (membership.userId === actingUserId) return { ok: false, reason: "self" };

      if (membership.role === "ADMIN" && role === "MEMBER") {
        const adminCount = await tx.organizationMember.count({
          where: { organizationId, role: "ADMIN" },
        });
        if (adminCount <= 1) return { ok: false, reason: "last_admin" };
      }

      await tx.organizationMember.update({
        where: { id: membershipId },
        data: { role },
      });
      return { ok: true };
    },
    { isolationLevel: "Serializable" },
  );
}

export async function removeMember(
  organizationId: string,
  membershipId: string,
  actingUserId: string,
): Promise<MembershipMutationResult> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${organizationId})::bigint)`;

      const membership = await tx.organizationMember.findFirst({
        where: { id: membershipId, organizationId },
        select: { id: true, role: true, userId: true },
      });

      if (!membership) return { ok: false, reason: "not_found" };
      if (membership.userId === actingUserId) return { ok: false, reason: "self" };

      if (membership.role === "ADMIN") {
        const adminCount = await tx.organizationMember.count({
          where: { organizationId, role: "ADMIN" },
        });
        if (adminCount <= 1) return { ok: false, reason: "last_admin" };
      }

      await tx.organizationMember.delete({ where: { id: membershipId } });
      return { ok: true };
    },
    { isolationLevel: "Serializable" },
  );
}

export type WorkspaceSummary = {
  id: string;
  name: string;
  role: "ADMIN" | "MEMBER";
  isActive: boolean;
};


export type AcceptedInvitationResult =
  | { ok: true; organizationId: string; role: "ADMIN" | "MEMBER" }
  | {
      ok: false;
      reason:
        | "invalid"
        | "expired"
        | "email_mismatch"
        | "revoked"
        | "already_used"
        | "duplicate_membership";
    };

export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function acceptOrganizationInvitation(
  token: string,
  userId: string,
  userEmail: string,
): Promise<AcceptedInvitationResult> {
  const normalizedEmail = userEmail.toLowerCase().trim();
  const tokenHash = hashInvitationToken(token);

  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tokenHash})::bigint)`;

      const invitation = await tx.organizationInvitation.findUnique({
        where: { tokenHash },
      });
      if (!invitation) return { ok: false, reason: "invalid" };
      if (invitation.status === "REVOKED") return { ok: false, reason: "revoked" };
      if (invitation.status === "EXPIRED") return { ok: false, reason: "expired" };
      if (invitation.status === "ACCEPTED") return { ok: false, reason: "already_used" };
      if (invitation.expiresAt <= new Date()) return { ok: false, reason: "expired" };
      if (invitation.email.toLowerCase().trim() !== normalizedEmail) {
        return { ok: false, reason: "email_mismatch" };
      }

      const existingMembership = await tx.organizationMember.findUnique({
        where: {
          userId_organizationId: {
            userId,
            organizationId: invitation.organizationId,
          },
        },
      });

      if (!existingMembership) {
        try {
          await tx.organizationMember.create({
            data: {
              userId,
              organizationId: invitation.organizationId,
              role: invitation.role,
            },
          });
        } catch {
          return { ok: false, reason: "duplicate_membership" };
        }
      }

      await tx.organizationInvitation.update({
        where: { id: invitation.id },
        data: {
          status: "ACCEPTED",
          acceptedAt: new Date(),
        },
      });

      // The token was mailed to this address, so accepting proves the inbox.
      await tx.$executeRaw`UPDATE "User" SET "emailVerifiedAt" = now(), "updatedAt" = now()
        WHERE "id" = ${userId} AND "emailVerifiedAt" IS NULL`;

      return {
        ok: true,
        organizationId: invitation.organizationId,
        role: invitation.role,
      };
    },
    { isolationLevel: "Serializable" },
  );
}

export async function listWorkspacesForUser(
  userId: string,
  activeOrganizationId: string,
): Promise<WorkspaceSummary[]> {
  const rows = await db.organizationMember.findMany({
    where: { userId },
    orderBy: [{ createdAt: "asc" }],
    select: {
      role: true,
      organization: { select: { id: true, name: true } },
    },
  });

  return rows.map((row) => ({
    id: row.organization.id,
    name: row.organization.name,
    role: row.role,
    isActive: row.organization.id === activeOrganizationId,
  }));
}

export async function listOrganizationInvitations(
  organizationId: string,
): Promise<OrganizationInvitationRecord[]> {
  return db.organizationInvitation.findMany({
    where: {
      organizationId,
      status: "PENDING",
      expiresAt: { gt: new Date() },
    },
    orderBy: [{ createdAt: "desc" }],
  });
}

export async function createOrganizationInvitation(
  organizationId: string,
  createdById: string,
  email: string,
  role: "ADMIN" | "MEMBER",
  expiresAt: Date,
): Promise<
  | { ok: true; invitation: OrganizationInvitationRecord; inviteToken: string }
  | { ok: false; reason: "duplicate" | "member_exists" }
> {
  const normalizedEmail = email.toLowerCase().trim();
  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(rawToken).digest("hex");

  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${organizationId})::bigint)`;

      const user = await tx.user.findUnique({
        where: { email: normalizedEmail },
        select: {
          id: true,
          memberships: {
            where: { organizationId },
            select: { id: true },
          },
        },
      });

      if ((user?.memberships.length ?? 0) > 0) {
        return { ok: false, reason: "member_exists" };
      }

      // Expire stale pending invitations lazily before evaluating uniqueness.
      await tx.organizationInvitation.updateMany({
        where: {
          organizationId,
          email: normalizedEmail,
          status: "PENDING",
          expiresAt: { lte: new Date() },
        },
        data: { status: "EXPIRED" },
      });

      const existing = await tx.organizationInvitation.findFirst({
        where: {
          organizationId,
          email: normalizedEmail,
          status: "PENDING",
        },
      });
      if (existing) return { ok: false, reason: "duplicate" };

      const invitation = await tx.organizationInvitation.create({
        data: {
          organizationId,
          email: normalizedEmail,
          role,
          status: "PENDING",
          createdById,
          tokenHash,
          expiresAt,
        },
      });

      return { ok: true, invitation, inviteToken: rawToken };
    },
    { isolationLevel: "Serializable" },
  );
}

export async function revokeOrganizationInvitation(
  organizationId: string,
  invitationId: string,
): Promise<{ ok: true } | { ok: false; reason: "not_found" }> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${organizationId})::bigint)`;

      const invitation = await tx.organizationInvitation.findFirst({
        where: {
          id: invitationId,
          organizationId,
          status: "PENDING",
        },
      });

      if (!invitation) return { ok: false, reason: "not_found" };

      await tx.organizationInvitation.update({
        where: { id: invitationId },
        data: {
          status: "REVOKED",
        },
      });
      return { ok: true };
    },
    { isolationLevel: "Serializable" },
  );
}

export type ResendInvitationResult =
  | { ok: true; invitation: OrganizationInvitationRecord; inviteToken: string }
  | {
      ok: false;
      reason: "not_found" | "expired" | "revoked" | "already_accepted";
    };

export async function resendOrganizationInvitation(
  organizationId: string,
  invitationId: string,
): Promise<ResendInvitationResult> {
  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(rawToken).digest("hex");

  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${organizationId})::bigint)`;

      const invitation = await tx.organizationInvitation.findFirst({
        where: { id: invitationId, organizationId },
      });

      if (!invitation) return { ok: false, reason: "not_found" };
      if (invitation.status === "REVOKED") return { ok: false, reason: "revoked" };
      if (invitation.status === "ACCEPTED") return { ok: false, reason: "already_accepted" };
      if (invitation.status === "EXPIRED") return { ok: false, reason: "expired" };
      if (invitation.expiresAt <= new Date()) {
        return { ok: false, reason: "expired" };
      }

      const updated = await tx.organizationInvitation.update({
        where: { id: invitationId },
        data: {
          tokenHash,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          status: "PENDING",
        },
      });

      return { ok: true, invitation: updated, inviteToken: rawToken };
    },
    { isolationLevel: "Serializable" },
  );
}
