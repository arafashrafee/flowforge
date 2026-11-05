import { Suspense } from "react";
import type { Metadata } from "next";

import { AuthBrand, AuthCardSkeleton } from "@/components/auth/auth-bits";
import { SignUpFormCard } from "./signup-form-card";

export const metadata: Metadata = { title: "Create account" };

export default function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  return (
    <div className="flex w-full max-w-sm flex-col gap-5">
      <AuthBrand
        title="Create your workspace"
        description="One account, your personal FlowForge workspace — free while we're in preview."
      />
      <Suspense fallback={<AuthCardSkeleton />}>
        <SignUpFormCard searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
