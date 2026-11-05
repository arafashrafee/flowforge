import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { DemoBadge, PageHeader } from "@/components/page-bits";
import { ExecutionsTable } from "@/components/executions/executions-table";
import { DEMO_EXECUTIONS } from "@/lib/fixtures/demo";

export const metadata = { title: "Executions" };

export default function ExecutionsPage() {
  return (
    <div>
      <PageHeader
        title="Executions"
        description="Filter, sort, and expand demo runs to preview the log surface. Live execution records come from the worker (wired in Phase 0.4C)."
        actions={<DemoBadge />}
      />

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Run history</CardTitle>
            <CardDescription>
              Newest first · expand a row for its synthetic log preview.
            </CardDescription>
          </div>
          <Badge variant="outline">{DEMO_EXECUTIONS.length} demo records</Badge>
        </CardHeader>
        <CardContent className="pt-2">
          <ExecutionsTable executions={DEMO_EXECUTIONS} />
        </CardContent>
      </Card>
    </div>
  );
}
