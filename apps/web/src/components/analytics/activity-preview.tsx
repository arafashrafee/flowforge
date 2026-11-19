import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { ExecutionTrend } from "@/components/analytics/execution-trends";
import { readExecutionAnalytics } from "@/lib/server/repositories/execution-analytics";

export async function ActivityPreview({ organizationId }: { organizationId: string }) {
  let data;
  try {
    data = await readExecutionAnalytics(organizationId, 7);
  } catch {
    // An analytics failure does not block the rest of the overview.
  }
  return (
    <Card>
      <CardHeader><div>
        <CardTitle>Execution activity</CardTitle>
        <CardDescription>Runs created in the last 7 UTC calendar days, including today.</CardDescription>
      </div></CardHeader>
      <CardContent>
        {data ? <ExecutionTrend data={data} /> : <p role="alert">Execution activity is temporarily unavailable.</p>}
      </CardContent>
      <CardFooter>
        <Link href="/analytics?days=7" prefetch={false} className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
          Open analytics
          <ArrowRight aria-hidden className="size-3" />
        </Link>
      </CardFooter>
    </Card>
  );
}
