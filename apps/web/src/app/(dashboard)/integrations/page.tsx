import { Plug, Workflow } from "lucide-react";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { DemoBadge, PageHeader } from "@/components/page-bits";
import { DEMO_INTEGRATIONS } from "@/lib/fixtures/demo";

export const metadata = { title: "Integrations" };

export default function IntegrationsPage() {
  return (
    <div>
      <PageHeader
        title="Integrations"
        description="The connector surface FlowForge ships with. “Connected” reflects the demo fixtures only — credentials vault arrives in a later phase."
        actions={<DemoBadge />}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        {DEMO_INTEGRATIONS.map((int) => (
          <Card key={int.id}>
            <CardContent className="flex items-start gap-3 pt-4">
              <span
                className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted"
                aria-hidden
              >
                {int.category === "Triggers" ? (
                  <Workflow className="size-4 text-muted-foreground" />
                ) : (
                  <Plug className="size-4 text-muted-foreground" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-sm font-medium">{int.name}</p>
                  <Badge
                    variant={int.status === "connected" ? "success" : "neutral"}
                  >
                    {int.status === "connected" ? "Connected" : "Available"}
                  </Badge>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {int.category} · {int.description}
                </p>
              </div>
            </CardContent>
            <CardFooter>
              <span className="text-[11px] text-muted-foreground">
                Fixture entry — configuration UI arrives with credentials vault.
              </span>
            </CardFooter>
          </Card>
        ))}
      </div>
    </div>
  );
}
