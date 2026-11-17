import Link from "next/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/page-bits";
import { ExecutionsTable } from "@/components/executions/executions-table";
import { requireOrganizationPermission } from "@/lib/server/authorization";
import { InvalidExecutionHistoryCursor, listWorkflowExecutionsForOrganization } from "@/lib/server/repositories/workflow-executions";
import { executionHistoryQuerySchema, executionHistoryHref } from "@/lib/execution-history";

export const metadata = { title: "Executions" };
export const instant = false;

export default async function ExecutionsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const context = await requireOrganizationPermission("workflow:read");
  const query = executionHistoryQuerySchema.safeParse(await searchParams);
  if (!query.success) return <HistoryError invalid />;
  let result;
  try {
    result = await listWorkflowExecutionsForOrganization(context.organizationId, query.data);
  } catch (error) {
    return <HistoryError invalid={error instanceof InvalidExecutionHistoryCursor} />;
  }
  const nextHref = result.nextCursor ? executionHistoryHref(query.data, result.nextCursor) : null;
  return (
    <div>
      <PageHeader title="Executions" description="Run history for your current workspace." />
      <Card>
        <CardHeader><div><CardTitle>Run history</CardTitle>
          <CardDescription>Newest first · UTC timestamps · elapsed time includes waiting. In-progress durations appear when the run finishes.</CardDescription>
        </div></CardHeader>
        <CardContent className="pt-2"><ExecutionsTable executions={result.executions} query={query.data} nextHref={nextHref} /></CardContent>
      </Card>
    </div>
  );
}

function HistoryError({ invalid }: { invalid: boolean }) {
  return <div><PageHeader title="Executions" description="Run history for your current workspace." />
    <Card><CardContent className="pt-6">
      <p role="alert">{invalid ? "Invalid history filters or cursor. Reset the filters to continue." : "Execution history is temporarily unavailable. Try again."}</p>
      <Link href="/executions" prefetch={false} className="mt-3 inline-block text-sm underline">{invalid ? "Reset filters" : "Try again"}</Link>
    </CardContent></Card>
  </div>;
}
