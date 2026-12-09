import { Suspense } from "react";
import type { Metadata } from "next";

import { AuthBrand, AuthCardSkeleton } from "@/components/auth/auth-bits";
import { VerifyEmailForm } from "@/components/auth/account-forms";

export const metadata: Metadata = { title: "Confirm your email", referrer: "no-referrer" };

async function VerifyEmailCard({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams;
  return <VerifyEmailForm token={typeof token === "string" ? token : ""} />;
}

export default function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  return (
    <div className="flex w-full max-w-sm flex-col gap-5">
      <AuthBrand
        title="Confirm your email"
        description="Confirming proves you own this address and lets you invite teammates."
      />
      <Suspense fallback={<AuthCardSkeleton />}>
        <VerifyEmailCard searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
