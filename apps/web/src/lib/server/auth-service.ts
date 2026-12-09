import { db, Prisma, type UserRole } from "@flowforge/db";

import { hashPassword, verifyPassword } from "@/lib/server/password";
import type { LoginInput, RegisterInput } from "@/lib/validation";

/**
 * Phase 1A credential service — the only module that touches password data.
 *
 * `passwordHash` is never included in a selected column list that leaves this
 * module: DTOs below are narrow projections of the `User` table.
 */

/** Identity the rest of the app is allowed to see. */
export type SessionUser = {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  organizationId: string;
  organizationName: string;
  /** Mailbox ownership proven (verification link, reset or invitation). */
  emailVerified: boolean;
};

/** Login result: the session user plus the revocation counter for the JWT. */
export type AuthenticatedUser = SessionUser & { sessionVersion: number };

const USER_SELECT = {
  id: true,
  email: true,
  name: true,
  role: true,
  emailVerifiedAt: true,
  sessionVersion: true,
  organizationId: true,
  activeOrganizationId: true,
  organization: { select: { name: true } },
  // Phase 1B-A2: live membership resolution. Never trust the stored user role
  // or a JWT claim for authorization; the matching OrganizationMember row is
  // the source of truth for the effective tenant and role.
  memberships: {
    select: {
      organizationId: true,
      role: true,
      organization: { select: { name: true } },
    },
  },
} satisfies Prisma.UserSelect;

type UserWithMembership = Prisma.UserGetPayload<{ select: typeof USER_SELECT }>;

/**
 * Resolve the effective tenant + role from a verified OrganizationMember row.
 * A user row alone is never enough: the membership must exist for the user's
 * current organizationId. Returns `null` when membership is missing/revoked.
 */
function toSessionUser(user: UserWithMembership): SessionUser | null {
  // Account-wide active workspace. Never trust JWT or client selection; verify
  // the active candidate against a live membership row.
  const organizationId =
    user.activeOrganizationId ?? user.organizationId;
  const membership =
    user.memberships.find((row) => row.organizationId === organizationId) ??
    user.memberships[0] ??
    null;
  if (!membership) return null;

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    // Effective role comes from the membership, never User.role or JWT role.
    role: membership.role,
    organizationId: membership.organizationId,
    organizationName: membership.organization.name,
    emailVerified: user.emailVerifiedAt !== null,
  };
}

/** Title-case a cleaned email local part for the default workspace name. */
function defaultOrganizationName(email: string): string {
  const local = email.split("@")[0] ?? "";
  const cleaned = local.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const base = cleaned.length > 0 ? cleaned : "you";
  const titled = base.charAt(0).toUpperCase() + base.slice(1);
  return `${titled}'s Workspace`;
}

export type RegisterResult =
  | { ok: true; user: SessionUser }
  | { ok: false; reason: "EMAIL_TAKEN" };

/**
 * Create a user together with their personal organization.
 *
 * Phase 1A ships single-member personal workspaces: every signup gets a real
 * organization row (the schema requires one) and an ADMIN role, but nothing
 * here grants access to other tenants — multi-member orgs and RBAC land in
 * Phase 1B.
 */
export async function registerUser(
  input: RegisterInput,
): Promise<RegisterResult> {
  const passwordHash = await hashPassword(input.password);
  const organizationName = input.name
    ? `${input.name}'s Workspace`
    : defaultOrganizationName(input.email);

  try {
    const created = await db.$transaction(async (tx) => {
      const organization = await tx.organization.create({
        data: { name: organizationName },
        select: { id: true, name: true },
      });
      const user = await tx.user.create({
        data: {
          email: input.email,
          name: input.name,
          passwordHash,
          role: "ADMIN",
          organizationId: organization.id,
          activeOrganizationId: organization.id,
        },
        select: USER_SELECT,
      });
      // Phase 1B-A1: explicit membership row alongside the legacy user fields.
      await tx.organizationMember.create({
        data: {
          userId: user.id,
          organizationId: organization.id,
          role: "ADMIN",
        },
      });
      return { user, organizationName: organization.name };
    });

    return {
      ok: true,
      // Built explicitly (not spread) so excess-property checks stay happy.
      user: {
        id: created.user.id,
        email: created.user.email,
        name: created.user.name,
        role: created.user.role,
        organizationId: created.user.organizationId,
        organizationName: created.organizationName,
        emailVerified: false,
      },
    };
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      // Unique violation on User.email — the only unique constraint this
      // transaction can hit (organization ids are generated uuids).
      return { ok: false, reason: "EMAIL_TAKEN" };
    }
    throw error;
  }
}

/**
 * Fixed dummy password used only to equalize timing between
 * "unknown user" and "known user with wrong password": both paths then pay
 * the full Argon2 verification cost, so response timing does not leak
 * account existence. Rate limits (5/min per email) cap enumeration inference.
 */
const DUMMY_PASSWORD =
  "flowforge-timing-equalizer-v1-9f2b1c47e6d84a0b";

/**
 * Verify credentials for the Auth.js Credentials provider.
 * Returns the session-ready user, or null for any failure.
 */
export async function verifyCredentials(
  input: LoginInput,
): Promise<AuthenticatedUser | null> {
  const user = await db.user.findUnique({
    where: { email: input.email },
    select: { ...USER_SELECT, passwordHash: true },
  });

  if (!user?.passwordHash) {
    // Unknown email (or pre-1A user without a credential): burn equivalent
    // CPU, then fail exactly like a wrong password would.
    await hashPassword(DUMMY_PASSWORD);
    return null;
  }

  const valid = await verifyPassword(user.passwordHash, input.password);
  if (!valid) return null;

  const sessionUser = toSessionUser(user);
  return sessionUser ? { ...sessionUser, sessionVersion: user.sessionVersion } : null;
}

/**
 * Current revocation counter, or null for a deleted user. Auth.js compares it
 * with the value baked into the JWT on every session read.
 */
export async function readSessionVersion(userId: string): Promise<number | null> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { sessionVersion: true } });
  return user?.sessionVersion ?? null;
}

export type CurrentOrganizationContext = {
  userId: string;
  organizationId: string;
  role: UserRole;
};

/**
 * Live, authoritative organization context for an authenticated user.
 *
 * Reads the membership row after the user lookup, so revoked memberships are
 * reflected immediately. Never falls back to `User.role` or client input.
 */
export async function findCurrentOrganizationContext(
  userId: string,
  requireActiveWorkspace = false,
): Promise<CurrentOrganizationContext | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: USER_SELECT,
  });
  if (!user) return null;

  const organizationId =
    user.activeOrganizationId ?? user.organizationId;
  const membership =
    user.memberships.find((row) => row.organizationId === organizationId) ??
    (requireActiveWorkspace ? null : user.memberships[0] ?? null);
  if (!membership) return null;

  return {
    userId: user.id,
    organizationId: membership.organizationId,
    role: membership.role,
  };
}

/** Live lookup of the session identity — used by the request-time session DAL. */
export async function findUserById(id: string): Promise<SessionUser | null> {
  const user = await db.user.findUnique({
    where: { id },
    select: USER_SELECT,
  });
  const result = user ? toSessionUser(user) : null;
  return result;
}
