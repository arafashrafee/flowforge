"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, LogOut, Settings } from "lucide-react";

import { signOutAction } from "@/app/actions/auth";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/**
 * Account menu: avatar trigger with a small pop-down (name/email, role badge,
 * settings link and the logout server action).
 *
 * Built on the native `<details>` disclosure — no popover dependency. Two
 * affordances close it for keyboard/pointer users: Escape and an
 * outside-pointerdown sync the state back through React.
 */

export type UserMenuProps = {
  user: { name: string | null; email: string; role: string };
  initials: string;
};

function roleLabel(role: string): string {
  switch (role) {
    case "ADMIN":
      return "Admin";
    case "MEMBER":
      return "Member";
    default:
      return role;
  }
}

export function UserMenu({ user, initials }: UserMenuProps) {
  const [open, setOpen] = useState(false);
  const detailsRef = useRef<HTMLDetailsElement>(null);

  // Keep state in sync with the native toggle (clicks on <summary>).
  const handleToggle = (event: React.ToggleEvent<HTMLDetailsElement>) => {
    setOpen(event.currentTarget.open);
  };

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      if (detailsRef.current && !detailsRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const displayName = user.name ?? user.email;

  return (
    <details
      ref={detailsRef}
      open={open}
      onToggle={handleToggle}
      className="group relative"
    >
      <summary
        className={cn(
          "flex h-8 cursor-pointer list-none select-none items-center gap-2 rounded-full border border-border bg-muted pl-1 pr-2",
          "transition-colors hover:bg-muted/70 focus-visible:outline focus-visible:outline-ring",
          "[&::-webkit-details-marker]:hidden",
        )}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`${displayName} — account menu`}
      >
        <span
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-background",
            "text-[10px] font-semibold text-muted-foreground",
          )}
          aria-hidden
        >
          {initials}
        </span>
        <span className="hidden max-w-24 truncate text-xs font-medium sm:inline">
          {displayName}
        </span>
        <ChevronDown
          aria-hidden
          className="size-3 text-muted-foreground transition-transform duration-150 group-open:rotate-180"
        />
      </summary>

      <div
        role="menu"
        aria-orientation="vertical"
        className={cn(
          "absolute right-0 top-full z-40 mt-2 w-60 rounded-xl border border-border bg-card p-1.5",
          "shadow-overlay outline-none animate-fade-in",
        )}
      >
        <div className="px-2.5 pb-2 pt-1.5">
          <p className="truncate text-xs font-semibold">{displayName}</p>
          <p className="truncate text-[11px] text-muted-foreground">{user.email}</p>
          <Badge variant="neutral" className="mt-1.5">
            {roleLabel(user.role)}
          </Badge>
        </div>

        <Link
          href="/settings"
          role="menuitem"
          className={cn(
            "flex h-8 items-center gap-2 rounded-lg px-2.5 text-xs font-medium",
            "text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground",
          )}
        >
          <Settings aria-hidden className="size-3.5" />
          Settings
        </Link>

        <form action={signOutAction}>
          <button
            type="submit"
            role="menuitem"
            className={cn(
              "flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-xs font-medium",
              "text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground",
              "outline-offset-2 focus-visible:outline focus-visible:outline-ring",
            )}
          >
            <LogOut aria-hidden className="size-3.5" />
            Sign out
          </button>
        </form>
      </div>
    </details>
  );
}
