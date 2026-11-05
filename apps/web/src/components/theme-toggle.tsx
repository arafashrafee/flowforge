"use client";

import { useTheme } from "next-themes";
import { Moon, Sun } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Theme toggle without client state: icon visibility is driven purely by
 * the `.dark` class on <html>, so there is no hydration drift and no
 * setState-in-effect. Works for system/ light/ dark strategies alike.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const { setTheme } = useTheme();

  function toggle() {
    const dark = document.documentElement.classList.contains("dark");
    setTheme(dark ? "light" : "dark");
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Toggle color theme"
      title="Toggle theme"
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground",
        "transition-colors hover:bg-muted hover:text-foreground",
        className,
      )}
    >
      {/* deterministically rendered; dark variant shown via CSS */}
      <Sun aria-hidden className="hidden size-4 dark:block" />
      <Moon aria-hidden className="size-4 dark:hidden" />
    </button>
  );
}
