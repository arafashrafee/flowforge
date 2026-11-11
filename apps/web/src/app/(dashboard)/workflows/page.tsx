import Link from "next/link";
import { Plus } from "lucide-react";

import { PageHeader } from "@/components/page-bits";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/page-bits";
import { requireOrganizationMembership } from "@/lib/server/authorization";
import { listWorkflowsForOrganization } from "@/lib/server/repositories/workflows";

export const metadata = { title: "Workflows" };

export const instant = false;

export default async function WorkflowsPage() {
  const context = await requireOrganizationMembership();
  const workflows = await listWorkflowsForOrganization(context.organizationId);

  return (
    <div>
      <PageHeader
        title="Workflows"
        description="Server-backed workflows for the current organization. Only persisted drafts are shown here."
        actions={
          <Link href="/workflows/new">
            <Button variant="primary">
              <Plus aria-hidden className="size-4" />
              New workflow
            </Button>
          </Link>
        }
      />

      {workflows.length === 0 ? (
        <EmptyState
          title="No saved workflows yet"
          description="Create a workflow in the visual editor, then save it to reopen later."
        />
      ) : (
        <ul className="grid gap-3">
          {workflows.map((workflow) => (
            <li key={workflow.id}>
              <Card>
                <CardHeader>
                  <div>
                    <CardTitle>{workflow.name}</CardTitle>
                    <CardDescription>
                      {workflow.description ?? "No description"}
                    </CardDescription>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Updated {workflow.updatedAt.toLocaleString()}
                    {workflow.draft ? ` · revision ${workflow.draft.revision}` : ""}
                  </div>
                </CardHeader>
                <CardContent>
                  <Link href={`/workflows/${workflow.id}/edit`} className="text-sm font-medium text-accent hover:underline">
                    Open draft
                  </Link>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
