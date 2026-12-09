import { Suspense } from "react";
import type { PropsWithChildren } from "react";

import { Sidebar } from "@/components/app-shell/sidebar";
import { TopBar } from "@/components/app-shell/topbar";
import { connection } from "next/server";
import { requireOrganizationMembership } from "@/lib/server/authorization";
import { listWorkspacesForUser } from "@/lib/server/repositories/organizations";
import type { WorkspaceSummary } from "@/lib/server/repositories/organizations";
import type { OrganizationContext } from "@/lib/server/authorization";
import type { SessionUser } from "@/lib/server/auth-service";
import { Skeleton } from "@/components/ui/skeleton";
import { VerifyEmailBanner } from "@/components/auth/account-forms";
import { initialsFor, requireUser } from "@/lib/server/session";

const FOOTER_NOTE =
  "FlowForge · interactive preview — sections marked “demo” render synthetic fixtures, not live data.";

const NAV_PLACEHOLDERS = [0, 1, 2, 3, 4, 5, 6, 7] as const;

/**
 * Dashboard app shell: persistent sidebar (desktop), topbar, content well.
 *
 * The shell itself requires a live session, so it renders only after the
 * `requireUser()` call resolves (`AuthorizedShell` sits inside Suspense to
 * keep the static shell prerenderable under `cacheComponents`). Until then
 * the skeleton fallback streams in — protected children never render for
 * anonymous visitors.
 */
export const instant = false;

export default async function DashboardLayout({ children }: PropsWithChildren) {
  // Ensure the dashboard is never partially prerendered as a static shell.
  // This guarantees that protected tree content is not streamed before live
  // authentication and tenant authorization are evaluated.
  await connection();

  // Resolve live identity and authorization before returning any component tree.
  // This removes the suspended authenticated page payload from the fallback.
  const [user, context] = await Promise.all([requireUser(), requireOrganizationMembership()]);
  const workspaces = await listWorkspacesForUser(context.userId, context.organizationId);

  return (
    <Suspense fallback={<DashboardShellFallback />}>
      <AuthorizedShell
        user={user}
        context={context}
        workspaces={workspaces}
      >
        {children}
      </AuthorizedShell>
    </Suspense>
  );
}

async function AuthorizedShell({
  children,
  user,
  context,
  workspaces,
}: PropsWithChildren & {
  user: SessionUser;
  context: OrganizationContext;
  workspaces: WorkspaceSummary[];
}) {
  return (
    <div className="flex min-h-dvh w-full">
      <Sidebar organizationName={user.organizationName} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          user={{ name: user.name, email: user.email, role: user.role }}
          organizationName={user.organizationName}
          initials={initialsFor(user)}
          workspaces={workspaces}
          activeWorkspaceId={context.organizationId}
          activeWorkspaceRole={context.role}
        />
        {!user.emailVerified && <VerifyEmailBanner email={user.email} />}
        <main
          id="main-content"
          className="flex-1 px-4 pb-10 pt-6 md:px-8"
        >
          {/* Content well: readable max width, full width on large screens */}
          <div className="mx-auto w-full max-w-6xl">{children}</div>
        </main>
        <footer className="border-t border-border px-4 py-3 md:px-6">
          <p className="mx-auto max-w-6xl text-[11px] text-muted-foreground">
            {FOOTER_NOTE}
          </p>
        </footer>
      </div>
    </div>
  );
}

/** Static silhouette of the shell shown while the session resolves. */
function DashboardShellFallback() {
  return (
    <div className="flex min-h-dvh w-full">
      <div
        aria-hidden
        className="hidden w-60 shrink-0 flex-col gap-2 border-r border-border bg-card p-3 lg:flex"
      >
        <Skeleton className="h-7 w-32" />
        <div className="mt-3 grid gap-1">
          {NAV_PLACEHOLDERS.map((key) => (
            <Skeleton key={key} className="h-8 w-full" />
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div
          aria-hidden
          className="flex h-14 items-center justify-between border-b border-border px-4 md:px-6"
        >
          <Skeleton className="h-4 w-24" />
          <Skeleton className="size-8 rounded-full" />
        </div>
        <main id="main-content" className="flex-1" />
      </div>
    </div>
  );
}
