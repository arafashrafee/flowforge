import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DemoBadge, PageHeader } from "@/components/page-bits";
import { WorkflowsTable } from "@/components/workflows/workflows-table";
import { DEMO_WORKFLOWS } from "@/lib/fixtures/demo";

export const metadata = { title: "Workflows" };

export default function WorkflowsPage() {
  return (
    <div>
      <PageHeader
        title="Workflows"
        description="Search, filter, and sort the demo fixture set. Building and publishing workflows is not part of this phase."
        actions={
          <>
            <DemoBadge />
            {/* Honest disabled action — real creation arrives in Phase 0.4C+ */}
            <Button variant="primary" disabled title="Available in an upcoming phase">
              <Plus aria-hidden />
              New workflow
            </Button>
          </>
        }
      />

      <WorkflowsTable workflows={DEMO_WORKFLOWS} />

      <p className="mt-6 text-xs text-muted-foreground">
        {DEMO_WORKFLOWS.length} fixture workflows · persisted workflows, live
        status filters, and the editor arrive with real data wiring.
      </p>
    </div>
  );
}
