"use client";

import { useTransition, useState } from "react";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

type Workspace = {
  id: string;
  name: string;
  role: "ADMIN" | "MEMBER";
};

type Props = {
  workspaces: Workspace[];
  activeWorkspaceId: string;
  activeRole: "ADMIN" | "MEMBER";
};

export function WorkspaceSwitcher({
  workspaces,
  activeWorkspaceId,
  activeRole,
}: Props) {
  const router = useRouter();
  const [selected, setSelected] = useState(activeWorkspaceId);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const onChange = (nextWorkspaceId: string) => {
    if (nextWorkspaceId === selected || isPending) return;
    setError(null);
    startTransition(async () => {
      try {
        const response = await fetch("/api/workspaces/switch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ organizationId: nextWorkspaceId }),
        });
        const body = (await response.json().catch(() => null)) as
          | { error?: string }
          | null;

        if (!response.ok) {
          setError(body?.error ?? "Could not switch workspaces.");
          return;
        }
        setSelected(nextWorkspaceId);
        router.refresh();
      } catch {
        setError("Could not switch workspaces.");
      }
    });
  };

  const activeWorkspace = workspaces.find((item) => item.id === selected);

  return (
    <div className="relative flex items-center gap-2">
      <label className="sr-only" htmlFor="workspace-switcher">
        Active workspace
      </label>
      <select
        id="workspace-switcher"
        value={selected}
        disabled={isPending || workspaces.length <= 1}
        onChange={(event) => onChange(event.target.value)}
        aria-busy={isPending}
        title={activeWorkspace?.name}
        className={cn(
          "max-w-44 truncate rounded-md border border-border bg-card px-2 py-1.5 text-xs font-medium text-foreground outline-none",
          "transition-colors hover:border-accent focus-visible:ring-2 focus-visible:ring-accent",
          "disabled:cursor-wait disabled:opacity-60",
        )}
      >
        {workspaces.map((workspace) => (
          <option key={workspace.id} value={workspace.id}>
            {workspace.name}
          </option>
        ))}
      </select>
      <div className="flex shrink-0 items-center gap-1.5">
        {isPending ? (
          <span className="text-[11px] text-muted-foreground">Switching...</span>
        ) : (
          <Badge variant={activeRole === "ADMIN" ? "success" : "neutral"}>
            {activeRole === "ADMIN" ? "Admin" : "Member"}
          </Badge>
        )}
      </div>
      {error ? (
        <p role="alert" className="absolute right-0 top-full mt-1 text-[11px] text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
