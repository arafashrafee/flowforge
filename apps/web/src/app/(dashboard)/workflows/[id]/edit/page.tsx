import { roleHasPermission } from "@/lib/server/permissions";

import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-bits";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getCurrentOrganizationContext, requireOrganizationMembership } from "@/lib/server/authorization";
import { findManualExecutionVersion, findWorkflowForOrganization } from "@/lib/server/repositories/workflows";
import { listCredentialOptions } from "@/lib/server/repositories/credentials";
import type { WorkflowDraftContent } from "@/lib/workflows/draft-schema";
import { WorkflowEditor } from "@/components/workflows/workflow-editor";
import { ManualWorkflowRun } from "@/components/workflows/manual-workflow-run";

export const metadata = { title: "Workflow editor" };

export const instant = false;

export default async function WorkflowEditPage({ params }: { params: Promise<{ id: string }> }) {
  const resolved = await params;
  const activeContext = await getCurrentOrganizationContext(true);
  // This request-time stamp lets a refreshed editor recover an intent rejected under an older context.
  // eslint-disable-next-line react-hooks/purity
  const contextCheckedAt = Date.now();
  const context = activeContext ?? await requireOrganizationMembership();
  if (!context) notFound();

  const workflow = await findWorkflowForOrganization(context.organizationId, resolved.id);
  if (!workflow) notFound();
  const canExecute = activeContext !== null && roleHasPermission(activeContext.role, "workflow:execute");
  const runnableVersion = canExecute && workflow.activeVersionId
    ? await findManualExecutionVersion(context.organizationId, workflow.id)
    : null;

  const canWrite = roleHasPermission(context.role, "workflow:write");
  // Names and ids only, so editors can reference a credential without seeing it.
  const credentialOptions = canWrite ? await listCredentialOptions(context.organizationId) : [];

  return (
    <div className="flex min-h-0 flex-col gap-4">
      <PageHeader
        title={workflow.name}
        description="Edit your draft, publish a version, and inspect published history."
        actions={canExecute ? (
          <ManualWorkflowRun
            workflowId={workflow.id}
            workflowName={workflow.name}
            actorId={context.userId}
            workspaceId={context.organizationId}
            contextCheckedAt={contextCheckedAt}
            version={runnableVersion}
            unavailableReason={workflow.activeVersionId
              ? "This published version cannot be run manually."
              : "Publish a version to run this workflow."}
          />
        ) : undefined}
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
            canWrite={canWrite}
            credentialOptions={credentialOptions}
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
