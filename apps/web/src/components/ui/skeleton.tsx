import * as React from "react";
import { cn } from "@/lib/utils";

/** Shimmer-free skeleton: soft pulsing blocks matching surface tones. */
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn(
        "animate-pulse rounded-md bg-muted transition-opacity",
        className,
      )}
      {...props}
    />
  );
}

export { Skeleton };
