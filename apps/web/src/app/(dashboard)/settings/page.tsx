import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { DemoBadge, PageHeader } from "@/components/page-bits";
import { DEMO_WORKSPACE } from "@/lib/fixtures/demo";

export const metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <div>
      <PageHeader
        title="Settings"
        description="Read-only preview of the settings surface. Inputs render current fixture values and are disabled until tenancy lands (Phase 1)."
        actions={<DemoBadge />}
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Workspace</CardTitle>
              <CardDescription>
                Identity for {DEMO_WORKSPACE.name} (demo fixture).
              </CardDescription>
            </div>
            <Badge variant="neutral">Read-only</Badge>
          </CardHeader>
          <CardContent>
            <div className="grid gap-4">
              <label className="grid gap-1.5">
                <span className="text-xs font-medium">Workspace name</span>
                <Input value={DEMO_WORKSPACE.name} disabled aria-readonly />
              </label>
              <label className="grid gap-1.5">
                <span className="text-xs font-medium">Plan</span>
                <Input value={DEMO_WORKSPACE.plan} disabled aria-readonly />
              </label>
            </div>
          </CardContent>
          <CardFooter>
            <span className="text-[11px] text-muted-foreground">
              Editing becomes available with organizations (database-backed tenancy).
            </span>
          </CardFooter>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Environment</CardTitle>
              <CardDescription>
                Runtime status of supporting services.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <ul role="list" className="grid gap-2 text-sm">
              <li className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                <span className="font-medium">PostgreSQL (Prisma)</span>
                <Badge variant="success">Migrated</Badge>
              </li>
              <li className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                <span className="font-medium">Redis + BullMQ worker</span>
                <Badge variant="success">Phase 0.3 complete</Badge>
              </li>
              <li className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                <span className="font-medium">Workflow engine</span>
                <Badge variant="neutral">Pending (Phase 3)</Badge>
              </li>
              <li className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
                <span className="font-medium">Authentication</span>
                <Badge variant="neutral">Pending (Phase 1)</Badge>
              </li>
            </ul>
          </CardContent>
          <CardFooter>
            <span className="text-[11px] text-muted-foreground">
              Reflects the roadmap status at time of this build.
            </span>
          </CardFooter>
        </Card>
      </div>
    </div>
  );
}
