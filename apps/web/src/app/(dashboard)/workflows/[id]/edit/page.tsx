import { roleHasPermission } from "@/lib/server/permissions";

import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-bits";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireOrganizationMembership } from "@/lib/server/authorization";
import { findWorkflowForOrganization } from "@/lib/server/repositories/workflows";
import type { WorkflowDraftContent } from "@/lib/workflows/draft-schema";
import { WorkflowEditor } from "@/components/workflows/workflow-editor";

export const metadata = { title: "Workflow editor" };

export const instant = false;

export default async function WorkflowEditPage({ params }: { params: Promise<{ id: string }> }) {
  const resolved = await params;
  const context = await requireOrganizationMembership();
  if (!context) notFound();

  const workflow = await findWorkflowForOrganization(context.organizationId, resolved.id);
  if (!workflow) notFound();

  return (
    <div className="flex min-h-0 flex-col gap-4">
      <PageHeader
        title={workflow.name}
        description="Edit your draft, publish a version, and inspect published history."
      />

      <Card className="overflow-hidden">
        <CardHeader>
          <div>
            <CardTitle>Visual canvas</CardTitle>
            <CardDescription>
              Drag foundational nodes and edit their configuration. Save draft preserves the current graph on the server.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="overflow-hidden p-0">
          <WorkflowEditor
            canPublish={roleHasPermission(context.role, "workflow:publish")}
            canWrite={roleHasPermission(context.role, "workflow:write")}
            workflowId={workflow.id}
            workflowName={workflow.name}
            initialDraft={workflow.draft?.content as WorkflowDraftContent ?? null}
            initialRevision={workflow.draft?.revision ?? null}
          />
        </CardContent>
      </Card>
    </div>
  );
}
