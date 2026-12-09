import { Suspense } from "react";
import type { Metadata } from "next";

import { AuthBrand, AuthCardSkeleton } from "@/components/auth/auth-bits";
import { ResetPasswordForm } from "@/components/auth/account-forms";

export const metadata: Metadata = { title: "Choose a new password", referrer: "no-referrer" };

async function ResetPasswordCard({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams;
  return <ResetPasswordForm token={typeof token === "string" ? token : ""} />;
}

export default function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  return (
    <div className="flex w-full max-w-sm flex-col gap-5">
      <AuthBrand
        title="Choose a new password"
        description="Use at least 12 characters. Saving signs you out on every other device."
      />
      <Suspense fallback={<AuthCardSkeleton />}>
        <ResetPasswordCard searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
