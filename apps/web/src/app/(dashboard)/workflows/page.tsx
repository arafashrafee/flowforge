import Link from "next/link";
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
        description="Browse the demo workflows or build a graph in the visual editor."
        actions={
          <>
            <DemoBadge />
            <Button asChild variant="primary">
              <Link href="/workflows/new">
                <Plus aria-hidden />
                Open editor
              </Link>
            </Button>
          </>
        }
      />

      <WorkflowsTable workflows={DEMO_WORKFLOWS} />

      <p className="mt-6 text-xs text-muted-foreground">
        {DEMO_WORKFLOWS.length} demo workflows. Editor changes stay in the current tab.
      </p>
    </div>
  );
}
