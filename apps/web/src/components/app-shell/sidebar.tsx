"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSyncExternalStore } from "react";
import { PanelLeftClose, PanelLeftOpen, Workflow } from "lucide-react";
import {
  NAV_ITEMS,
  isNavItemActive,
  type NavItem,
} from "@/components/app-shell/nav-config";
import { cn } from "@/lib/utils";

const STORAGE_KEY = "flowforge:sidebar-collapsed";
const EVENT_NAME = "flowforge:sidebar-toggle";

/** localStorage-backed preference store with no setState-in-effect. */
const collapseStore = {
  subscribe(onChange: () => void) {
    window.addEventListener(EVENT_NAME, onChange);
    window.addEventListener("storage", onChange);
    return () => {
      window.removeEventListener(EVENT_NAME, onChange);
      window.removeEventListener("storage", onChange);
    };
  },
  getSnapshot(): boolean {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  },
  /** SSR/first paint renders the expanded sidebar. */
  getServerSnapshot(): boolean {
    return false;
  },
};

/**
 * Desktop navigation sidebar with collapsible width.
 *
 * - Active item derived from the real URL (no fake state)
 * - Collapsed state persists in localStorage and survives reloads
 * - Collapse is icon-only + tooltips via title for simplicity
 */
export function Sidebar({ organizationName }: { organizationName: string }) {
  const pathname = usePathname();
  const collapsed = useSyncExternalStore(
    collapseStore.subscribe,
    collapseStore.getSnapshot,
    collapseStore.getServerSnapshot,
  );

  function toggle() {
    const next = !window.localStorage.getItem(STORAGE_KEY);
    window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
    window.dispatchEvent(new Event(EVENT_NAME));
  }

  return (
    <aside
      data-collapsed={collapsed}
      className={cn(
        "sticky top-0 z-20 hidden h-dvh shrink-0 flex-col border-r border-border bg-card",
        "transition-[width] duration-200 ease-out md:flex",
        collapsed ? "w-[60px]" : "w-60",
      )}
      aria-label="Primary navigation"
    >
      {/* Brand */}
      <div
        className={cn(
          "flex h-14 items-center gap-2 border-b border-border px-4",
          collapsed && "justify-center px-0",
        )}
      >
        <span
          className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground"
          aria-hidden
        >
          <Workflow className="size-4" strokeWidth={2.25} />
        </span>
        {!collapsed && (
          <span className="text-sm font-semibold tracking-tight">FlowForge</span>
        )}
      </div>

      {/* Nav */}
      <nav className="flex-1 overflow-y-auto px-2 py-3">
        <ul className="flex flex-col gap-0.5">
          {NAV_ITEMS.map((item) => (
            <SidebarLink
              key={item.href}
              item={item}
              pathname={pathname}
              collapsed={collapsed}
            />
          ))}
        </ul>
      </nav>

      {/* Footer: workspace chip + collapse control */}
      <div className="border-t border-border p-2">
        {!collapsed && (
          <div className="mb-2 px-2">
            <p className="truncate text-xs font-medium">{organizationName}</p>
            <p className="text-[11px] text-muted-foreground">
              Personal workspace
            </p>
          </div>
        )}
        <button
          type="button"
          onClick={toggle}
          aria-pressed={collapsed}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className={cn(
            "flex h-8 w-full items-center gap-2 rounded-lg px-2 text-xs text-muted-foreground",
            "transition-colors hover:bg-muted hover:text-foreground",
            collapsed && "justify-center px-0",
          )}
        >
          {collapsed ? (
            <PanelLeftOpen aria-hidden className="size-4" />
          ) : (
            <>
              <PanelLeftClose aria-hidden className="size-4" />
              <span>Collapse</span>
            </>
          )}
        </button>
      </div>
    </aside>
  );
}

function SidebarLink({
  item,
  pathname,
  collapsed,
}: {
  item: NavItem;
  pathname: string;
  collapsed: boolean;
}) {
  const active = isNavItemActive(item, pathname);
  const Icon = item.icon;

  return (
    <li>
      <Link
        href={item.href}
        aria-current={active ? "page" : undefined}
        title={collapsed ? item.label : undefined}
        className={cn(
          "flex h-9 items-center gap-2.5 rounded-lg text-sm font-medium outline-offset-2",
          "transition-colors focus-visible:outline focus-visible:outline-ring",
          "px-2.5",
          collapsed && "justify-center px-0",
          active
            ? "bg-muted text-foreground"
            : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
        )}
      >
        <Icon
          aria-hidden
          className={cn("size-4 shrink-0", active && "text-accent")}
        />
        {!collapsed && <span>{item.label}</span>}
      </Link>
    </li>
  );
}
