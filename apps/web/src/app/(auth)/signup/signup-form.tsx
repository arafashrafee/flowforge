"use client";

import { useActionState } from "react";
import Link from "next/link";
import { UserPlus } from "lucide-react";

import { signUpAction, type AuthFormState } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PASSWORD_MIN } from "@/lib/validation";
import { cn } from "@/lib/utils";

const INITIAL: AuthFormState = {};

const errorText = "text-xs text-danger";
const labelClass = "grid gap-1.5";
const labelSpan = "text-xs font-medium";

/**
 * Signup form island. On success the server action signs the new user in and
 * redirects, so this component only renders field-level errors.
 */
export function SignUpForm({ redirectTo }: { redirectTo: string }) {
  const [state, formAction, pending] = useActionState(signUpAction, INITIAL);

  const loginHref =
    redirectTo === "/"
      ? "/login"
      : `/login?from=${encodeURIComponent(redirectTo)}`;

  return (
    <div className="w-full rounded-xl border border-border bg-card shadow-panel">
      <form action={formAction} className="grid gap-4 px-5 py-5" noValidate>
        <input type="hidden" name="from" value={redirectTo} />

        <label className={labelClass}>
          <span className={labelSpan}>
            Name <span className="font-normal text-muted-foreground">(optional)</span>
          </span>
          <Input
            type="text"
            name="name"
            autoComplete="name"
            maxLength={80}
            placeholder="Ada Lovelace"
            aria-invalid={state.fieldErrors?.name ? true : undefined}
            aria-describedby={state.fieldErrors?.name ? "signup-name-error" : undefined}
          />
          {state.fieldErrors?.name && (
            <p id="signup-name-error" role="alert" className={errorText}>
              {state.fieldErrors.name}
            </p>
          )}
        </label>

        <label className={labelClass}>
          <span className={labelSpan}>Email</span>
          <Input
            type="email"
            name="email"
            autoComplete="email"
            required
            placeholder="you@company.com"
            aria-invalid={state.fieldErrors?.email ? true : undefined}
            aria-describedby={state.fieldErrors?.email ? "signup-email-error" : undefined}
          />
          {state.fieldErrors?.email && (
            <p id="signup-email-error" role="alert" className={errorText}>
              {state.fieldErrors.email}
            </p>
          )}
        </label>

        <label className={labelClass}>
          <span className={labelSpan}>Password</span>
          <Input
            type="password"
            name="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN}
            placeholder="••••••••••••"
            aria-invalid={state.fieldErrors?.password ? true : undefined}
            aria-describedby={state.fieldErrors?.password ? "signup-password-hint" : undefined}
          />
          {state.fieldErrors?.password ? (
            <p id="signup-password-hint" role="alert" className={errorText}>
              {state.fieldErrors.password}
            </p>
          ) : (
            <p id="signup-password-hint" className="text-[11px] text-muted-foreground">
              At least {PASSWORD_MIN} characters. Length beats rule-bowls —
              passphrases welcome.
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
          <UserPlus aria-hidden className="size-4" />
          {pending ? "Creating account…" : "Create account"}
        </Button>
      </form>

      <div className="border-t border-border px-5 py-3.5">
        <p className="text-xs text-muted-foreground">
          Already registered?{" "}
          <Link
            href={loginHref}
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            Log in
          </Link>
        </p>
      </div>
    </div>
  );
}
