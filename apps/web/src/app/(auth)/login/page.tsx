import { Suspense } from "react";
import type { Metadata } from "next";

import { AuthBrand, AuthCardSkeleton } from "@/components/auth/auth-bits";
import { LoginFormCard } from "./login-form-card";

export const metadata: Metadata = { title: "Log in" };

export default function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[]; reset?: string | string[] }>;
}) {
  return (
    <div className="flex w-full max-w-sm flex-col gap-5">
      <AuthBrand
        title="Welcome back"
        description="Sign in to your FlowForge workspace."
      />
      {/* searchParams is request-time input under cacheComponents — keep its
          read in this boundary; absent users still let the static shell paint. */}
      <Suspense fallback={<AuthCardSkeleton />}>
        <LoginFormCard searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
