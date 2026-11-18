"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu, X, Workflow } from "lucide-react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  NAV_ITEMS,
  isNavItemActive,
} from "@/components/app-shell/nav-config";
import { ThemeToggle } from "@/components/theme-toggle";
import { UserMenu } from "@/components/app-shell/user-menu";
import { WorkspaceSwitcher } from "@/components/app-shell/workspace-switcher";
import { cn } from "@/lib/utils";

function titleFor(pathname: string): string {
  const match = NAV_ITEMS.find((item) => isNavItemActive(item, pathname));
  return match?.label ?? "FlowForge";
}

export type TopBarProps = {
  /** Live session identity — resolved server-side by the dashboard layout. */
  user: { name: string | null; email: string; role: string };
  organizationName: string;
  initials: string;
  workspaces?: { id: string; name: string; role: "ADMIN" | "MEMBER" }[];
  activeWorkspaceId?: string;
  activeWorkspaceRole?: "ADMIN" | "MEMBER";
};

/**
 * Top navigation header — page title, signed-in workspace chip, theme toggle,
 * the account menu (logout) and the accessible mobile navigation drawer.
 */
export function TopBar({
  user,
  organizationName,
  initials,
  workspaces = [],
  activeWorkspaceId,
  activeWorkspaceRole = "MEMBER",
}: TopBarProps) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  return (
    <header className="sticky top-0 z-30 flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-background/85 px-4 py-2 backdrop-blur md:px-6 lg:h-14 lg:flex-nowrap lg:py-0">
      {/* Mobile menu trigger */}
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger asChild>
          <button
            type="button"
            className={cn(
              "inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground",
              "transition-colors hover:bg-muted hover:text-foreground md:hidden",
            )}
            aria-label="Open navigation"
          >
            <Menu aria-hidden className="size-4" />
          </button>
        </Dialog.Trigger>

        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40 animate-fade-in" />
          <Dialog.Content
            aria-label="Navigation"
            className={cn(
              "fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-border bg-card",
              "shadow-overlay animate-drawer-in outline-none",
              "data-[state=closed]:animate-drawer-out",
            )}
          >
            <div className="flex h-14 items-center justify-between border-b border-border px-4">
              <Dialog.Title className="flex items-center gap-2 text-sm font-semibold tracking-tight">
                <span
                  className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground"
                  aria-hidden
                >
                  <Workflow className="size-4" strokeWidth={2.25} />
                </span>
                FlowForge
              </Dialog.Title>
              <Dialog.Close
                className={cn(
                  "inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground",
                  "transition-colors hover:bg-muted hover:text-foreground",
                )}
                aria-label="Close navigation"
              >
                <X aria-hidden className="size-4" />
              </Dialog.Close>
            </div>
            <nav className="flex-1 px-2 py-3" aria-label="Mobile navigation">
              <ul className="flex flex-col gap-0.5">
                {NAV_ITEMS.map((item) => {
                  const active = isNavItemActive(item, pathname);
                  const Icon = item.icon;
                  return (
                    <li key={item.href}>
                      <Dialog.Close asChild>
                        <Link
                          href={item.href}
                          aria-current={active ? "page" : undefined}
                          className={cn(
                            "flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium",
                            "transition-colors",
                            active
                              ? "bg-muted text-foreground"
                              : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                          )}
                        >
                          <Icon
                            aria-hidden
                            className={cn("size-4 shrink-0", active && "text-accent")}
                          />
                          <span>{item.label}</span>
                        </Link>
                      </Dialog.Close>
                    </li>
                  );
                })}
              </ul>
            </nav>
            <div className="border-t border-border px-4 py-3">
              <p className="truncate text-xs font-medium">{organizationName}</p>
              <p className="text-[11px] text-muted-foreground">
                Signed in as {user.name ?? user.email}
              </p>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <h1 className="text-sm font-semibold tracking-tight md:text-base">
        {titleFor(pathname)}
      </h1>

      <span
        className="hidden min-w-0 max-w-48 truncate rounded-md border border-border bg-muted px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground lg:inline-flex"
        title="Signed-in organization"
      >
        {organizationName}
      </span>

      <div className="order-last w-full min-w-0 lg:order-none lg:w-auto lg:shrink-0">
        <WorkspaceSwitcher
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId ?? organizationName}
          activeRole={activeWorkspaceRole}
        />
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-2">
        <ThemeToggle />
        <UserMenu user={user} initials={initials} />
      </div>
    </header>
  );
}
