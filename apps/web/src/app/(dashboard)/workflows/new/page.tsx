import { requireOrganizationPermission } from "@/lib/server/authorization";
import { PageHeader } from "@/components/page-bits";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { WorkflowEditor } from "@/components/workflows/workflow-editor";

export const metadata = { title: "Workflow editor" };

export const instant = false;

export default async function WorkflowEditorPage() {
  await requireOrganizationPermission("workflow:write");

  return (
    <div className="flex min-h-0 flex-col gap-4">
      <PageHeader
        title="Workflow editor"
        description="Build a workflow visually, save it as a draft, then publish a version to run it."
      />

      <Card className="overflow-hidden">
        <CardHeader>
          <div>
            <CardTitle>Visual canvas</CardTitle>
            <CardDescription>
              Drag foundational nodes from the palette. Select and press
              Delete/Backspace to remove nodes or edges.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="overflow-hidden p-0">
          <WorkflowEditor />
        </CardContent>
      </Card>
    </div>
  );
}
