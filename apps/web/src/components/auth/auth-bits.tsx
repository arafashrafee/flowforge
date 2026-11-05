import { Workflow } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Small server-safe building blocks shared by the auth screens
 * (`(auth)` route group) — brand header and the Suspense fallback that keeps
 * `searchParams` reads under a boundary for `cacheComponents`.
 */

export function AuthBrand({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="grid gap-5">
      <div className="flex items-center gap-2">
        <span
          className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground"
          aria-hidden
        >
          <Workflow className="size-4" strokeWidth={2.25} />
        </span>
        <span className="text-sm font-semibold tracking-tight">FlowForge</span>
      </div>
      <div className="grid gap-1.5">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
    </div>
  );
}

/** Matches the form card silhouette to avoid layout shift on resolve. */
export function AuthCardSkeleton() {
  return (
    <div
      aria-hidden
      className="w-full rounded-xl border border-border bg-card shadow-panel"
    >
      <div className="grid gap-4 px-5 py-5">
        <Skeleton className="h-3.5 w-20" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="mt-1 h-10 w-full" />
      </div>
      <div className="border-t border-border px-5 py-3.5">
        <Skeleton className="h-3.5 w-44" />
      </div>
    </div>
  );
}
