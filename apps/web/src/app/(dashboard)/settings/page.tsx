import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/page-bits";
import { requireOrganizationMembership } from "@/lib/server/authorization";
import {
  findOrganizationById,
  listOrganizationInvitations,
  listOrganizationMembers,
} from "@/lib/server/repositories/organizations";
import { InvitationManager } from "@/components/settings/invitation-manager";
import { OrganizationSettingsCard } from "@/components/settings/organization-settings-card";
import { TeamDirectory } from "@/components/settings/team-directory";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const context = await requireOrganizationMembership();
  const [organization, members, invitations] = await Promise.all([
    findOrganizationById(context.organizationId),
    listOrganizationMembers(context.organizationId),
    context.role === "ADMIN"
      ? listOrganizationInvitations(context.organizationId)
      : Promise.resolve([]),
  ]);

  if (!organization) {
    return (
      <div>
        <PageHeader
          title="Settings"
          description="Your organization could not be loaded."
        />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Settings"
        description="Manage your organization identity and team members."
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <OrganizationSettingsCard
          organization={organization}
          role={context.role}
        />
        <TeamDirectory
          members={members}
          currentUserId={context.userId}
          canManage={context.role === "ADMIN"}
        />
      </div>

      {context.role === "ADMIN" ? (
        <InvitationManager
          canManage={true}
          initialInvitations={invitations}
        />
      ) : null}

      <Card className="mt-4">
        <CardHeader>
          <div>
            <CardTitle>Environment</CardTitle>
            <CardDescription>Runtime status of supporting services.</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <ul role="list" className="grid gap-2 text-sm">
            <li className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <span className="font-medium">PostgreSQL (Prisma)</span>
              <Badge variant="success">Migrated</Badge>
            </li>
            <li className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <span className="font-medium">Redis + BullMQ worker</span>
              <Badge variant="success">Phase 0.3 complete</Badge>
            </li>
            <li className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <span className="font-medium">Workflow engine</span>
              <Badge variant="neutral">Pending (Phase 3)</Badge>
            </li>
            <li className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <span className="font-medium">Authentication</span>
              <Badge variant="success">Phase 1 complete</Badge>
            </li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
