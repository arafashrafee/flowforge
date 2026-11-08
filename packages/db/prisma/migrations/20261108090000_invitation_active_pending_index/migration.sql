-- Replace lifecycle status-specific uniqueness with one active pending invitation
-- per organization and normalized email. Historical accepted/revoked/expired rows
-- remain allowed, while expired pending rows stop blocking legitimate new
-- invitations because uniqueness now applies only to non-expired pending rows.
DROP INDEX IF EXISTS "OrganizationInvitation_organizationId_email_status_key";
DROP INDEX IF EXISTS "OrganizationInvitation_one_active_pending_key";

CREATE UNIQUE INDEX "OrganizationInvitation_one_active_pending_key"
ON "OrganizationInvitation" ("organizationId", "email")
WHERE "status" = 'PENDING';
