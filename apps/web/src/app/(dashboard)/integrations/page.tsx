import { KeyRound } from "lucide-react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/page-bits";
import { CredentialManager } from "@/components/integrations/credential-manager";
import { requireOrganizationMembership } from "@/lib/server/authorization";
import { roleHasPermission } from "@/lib/server/permissions";
import { listCredentials } from "@/lib/server/repositories/credentials";

export const metadata = { title: "Integrations" };

export default async function IntegrationsPage() {
  const context = await requireOrganizationMembership();
  const canManage = roleHasPermission(context.role, "credential:manage");
  const credentials = canManage ? await listCredentials(context.organizationId) : [];

  return (
    <div>
      <PageHeader
        title="Integrations"
        description="Encrypted credentials that HTTP Request nodes reference by ID. Secrets are write-only: once saved they are never shown again."
      />
      {canManage ? (
        <CredentialManager initialCredentials={credentials} />
      ) : (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <KeyRound className="size-4 text-muted-foreground" aria-hidden />
              <CardTitle>Credentials</CardTitle>
            </div>
            <CardDescription>Only workspace administrators can manage credentials.</CardDescription>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Ask an administrator to add the API credential your workflow needs, then pick it in the HTTP Request node.
          </CardContent>
        </Card>
      )}
    </div>
  );
}
