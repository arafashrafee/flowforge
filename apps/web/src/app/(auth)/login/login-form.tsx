"use client";

import { useActionState } from "react";
import Link from "next/link";
import { LogIn } from "lucide-react";

import { logInAction, type AuthFormState } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const INITIAL: AuthFormState = {};

const errorText = "text-xs text-danger";
const labelClass = "grid gap-1.5";
const labelSpan = "text-xs font-medium";

/**
 * Login form island: submit/pending states via `useActionState`; the server
 * action owns validation, rate limiting and the (safe) redirect.
 */
export function LoginForm({ redirectTo, passwordReset = false }: { redirectTo: string; passwordReset?: boolean }) {
  const [state, formAction, pending] = useActionState(logInAction, INITIAL);

  const signupHref =
    redirectTo === "/"
      ? "/signup"
      : `/signup?from=${encodeURIComponent(redirectTo)}`;

  return (
    <div className="w-full rounded-xl border border-border bg-card shadow-panel">
      <form action={formAction} className="grid gap-4 px-5 py-5" noValidate>
        <input type="hidden" name="from" value={redirectTo} />

        {passwordReset && !state.error && (
          <p role="status" className="rounded-lg bg-muted px-3 py-2 text-xs">
            Password updated. Sign in with your new password.
          </p>
        )}

        <label className={labelClass}>
          <span className={labelSpan}>Email</span>
          <Input
            type="email"
            name="email"
            autoComplete="email"
            required
            placeholder="you@company.com"
            aria-invalid={state.fieldErrors?.email ? true : undefined}
            aria-describedby={state.fieldErrors?.email ? "login-email-error" : undefined}
          />
          {state.fieldErrors?.email && (
            <p id="login-email-error" role="alert" className={errorText}>
              {state.fieldErrors.email}
            </p>
          )}
        </label>

        <label className={labelClass}>
          <span className="flex items-center justify-between">
            <span className={labelSpan}>Password</span>
            <Link
              href="/forgot-password"
              className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              Forgot password?
            </Link>
          </span>
          <Input
            type="password"
            name="password"
            autoComplete="current-password"
            required
            placeholder="••••••••••••"
            aria-invalid={state.fieldErrors?.password ? true : undefined}
            aria-describedby={state.fieldErrors?.password ? "login-password-error" : undefined}
          />
          {state.fieldErrors?.password && (
            <p id="login-password-error" role="alert" className={errorText}>
              {state.fieldErrors.password}
            </p>
          )}
        </label>

        {state.error && (
          <p role="alert" className={cn("rounded-lg bg-danger-soft px-3 py-2", errorText)}>
            {state.error}
          </p>
        )}

        <Button
          type="submit"
          variant="primary"
          className="mt-1 w-full"
          disabled={pending}
          aria-busy={pending}
        >
          <LogIn aria-hidden className="size-4" />
          {pending ? "Signing in…" : "Sign in"}
        </Button>
      </form>

      <div className="border-t border-border px-5 py-3.5">
        <p className="text-xs text-muted-foreground">
          Need an account?{" "}
          <Link
            href={signupHref}
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            Create one
          </Link>
        </p>
      </div>
    </div>
  );
}
