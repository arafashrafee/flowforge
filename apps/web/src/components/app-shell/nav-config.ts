import type { LucideIcon } from "lucide-react";
import {
  ChartColumn,
  LayoutDashboard,
  ListChecks,
  Plug,
  Settings,
  Workflow,
} from "lucide-react";

/**
 * Single source of truth for app navigation.
 * Every item maps to a real route — no placeholders.
 */
export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Exact match on "/" and prefix match otherwise. */
  exact?: boolean;
}

export function isNavItemActive(item: NavItem, pathname: string): boolean {
  if (item.exact) return pathname === item.href;
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

export const NAV_ITEMS: NavItem[] = [
  { label: "Overview", href: "/", icon: LayoutDashboard, exact: true },
  { label: "Workflows", href: "/workflows", icon: Workflow },
  { label: "Executions", href: "/executions", icon: ListChecks },
  { label: "Analytics", href: "/analytics", icon: ChartColumn },
  { label: "Integrations", href: "/integrations", icon: Plug },
  { label: "Settings", href: "/settings", icon: Settings },
];
