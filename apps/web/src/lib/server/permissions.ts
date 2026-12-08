/**
 * Phase 1B-A3 — centralized, role-based permissions.
 *
 * Permissions are intentionally coarse because the product only has two roles
 * today (ADMIN, MEMBER). Callers ask for a `Permission`, never for a role bit,
 * so adding a new role means editing `ROLE_PERMISSIONS` in exactly one place.
 *
 * Future extension: a new role (e.g. VIEWER, OWNER) is added to the web-app
 * `UserRole` union only in a later phase. Until then, roles are the two
 * database-backed values from `@prisma/client` and nothing else.
 */

import type { UserRole } from "@flowforge/db";

export type Permission =
  | "organization:read"
  | "organization:manage"
  | "credential:manage"
  | "workflow:read"
  | "workflow:write"
  | "workflow:publish"
  | "workflow:execute"
  | "workflow:delete";

export const ADMIN_PERMISSIONS: readonly Permission[] = [
  "organization:read",
  "organization:manage",
  "credential:manage",
  "workflow:read",
  "workflow:write",
  "workflow:publish",
  "workflow:execute",
  "workflow:delete",
];

export const MEMBER_PERMISSIONS: readonly Permission[] = [
  "organization:read",
  "workflow:read",
  "workflow:write",
  "workflow:delete",
];

export const ROLE_PERMISSIONS: Readonly<Record<UserRole, readonly Permission[]>> = {
  ADMIN: ADMIN_PERMISSIONS,
  MEMBER: MEMBER_PERMISSIONS,
} as const;

export function roleHasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export const ADMIN_ONLY_PERMISSIONS: readonly Permission[] = ADMIN_PERMISSIONS.filter(
  (permission) => !MEMBER_PERMISSIONS.includes(permission),
);
