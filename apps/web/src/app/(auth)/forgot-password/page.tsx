import type { Metadata } from "next";

import { AuthBrand } from "@/components/auth/auth-bits";
import { ForgotPasswordForm } from "@/components/auth/account-forms";

export const metadata: Metadata = { title: "Reset password" };

export default function ForgotPasswordPage() {
  return (
    <div className="flex w-full max-w-sm flex-col gap-5">
      <AuthBrand
        title="Forgot your password?"
        description="Enter your account email and we will send you a link to choose a new one."
      />
      <ForgotPasswordForm />
    </div>
  );
}
