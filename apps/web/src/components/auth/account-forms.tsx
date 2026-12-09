"use client";

import { useActionState } from "react";
import Link from "next/link";
import { KeyRound, MailCheck, Send } from "lucide-react";

import {
  confirmEmailAction,
  requestPasswordResetAction,
  resendVerificationAction,
  resetPasswordAction,
  type AccountFormState,
} from "@/app/actions/account";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const INITIAL: AccountFormState = {};
const card = "w-full rounded-xl border border-border bg-card shadow-panel";
const errorText = "text-xs text-danger";
const labelClass = "grid gap-1.5";
const labelSpan = "text-xs font-medium";
const linkClass = "font-medium text-foreground underline-offset-4 hover:underline";

function FormStatus({ state }: { state: AccountFormState }) {
  if (state.error) {
    return <p role="alert" className={cn("rounded-lg bg-danger-soft px-3 py-2", errorText)}>{state.error}</p>;
  }
  if (state.message) {
    return <p role="status" className="rounded-lg bg-muted px-3 py-2 text-xs">{state.message}</p>;
  }
  return null;
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  return message ? <p id={id} role="alert" className={errorText}>{message}</p> : null;
}

function CardFooter({ children }: { children: React.ReactNode }) {
  return (
    <div className="border-t border-border px-5 py-3.5">
      <p className="text-xs text-muted-foreground">{children}</p>
    </div>
  );
}

export function ForgotPasswordForm() {
  const [state, formAction, pending] = useActionState(requestPasswordResetAction, INITIAL);
  return (
    <div className={card}>
      <form action={formAction} className="grid gap-4 px-5 py-5" noValidate>
        <label className={labelClass}>
          <span className={labelSpan}>Email</span>
          <Input type="email" name="email" autoComplete="email" required placeholder="you@company.com"
            aria-invalid={state.fieldErrors?.email ? true : undefined}
            aria-describedby={state.fieldErrors?.email ? "forgot-email-error" : undefined} />
          <FieldError id="forgot-email-error" message={state.fieldErrors?.email} />
        </label>
        <FormStatus state={state} />
        <Button type="submit" variant="primary" className="mt-1 w-full" disabled={pending} aria-busy={pending}>
          <Send aria-hidden className="size-4" />
          {pending ? "Sending…" : "Send reset link"}
        </Button>
      </form>
      <CardFooter>Remembered it? <Link href="/login" className={linkClass}>Back to sign in</Link></CardFooter>
    </div>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, formAction, pending] = useActionState(resetPasswordAction, INITIAL);
  return (
    <div className={card}>
      <form action={formAction} className="grid gap-4 px-5 py-5" noValidate>
        <input type="hidden" name="token" value={token} />
        <label className={labelClass}>
          <span className={labelSpan}>New password</span>
          <Input type="password" name="password" autoComplete="new-password" required placeholder="At least 12 characters"
            aria-invalid={state.fieldErrors?.password ? true : undefined}
            aria-describedby={state.fieldErrors?.password ? "reset-password-error" : undefined} />
          <FieldError id="reset-password-error" message={state.fieldErrors?.password} />
        </label>
        <label className={labelClass}>
          <span className={labelSpan}>Confirm new password</span>
          <Input type="password" name="confirmPassword" autoComplete="new-password" required
            aria-invalid={state.fieldErrors?.confirmPassword ? true : undefined}
            aria-describedby={state.fieldErrors?.confirmPassword ? "reset-confirm-error" : undefined} />
          <FieldError id="reset-confirm-error" message={state.fieldErrors?.confirmPassword} />
        </label>
        <FormStatus state={state} />
        <Button type="submit" variant="primary" className="mt-1 w-full" disabled={pending} aria-busy={pending}>
          <KeyRound aria-hidden className="size-4" />
          {pending ? "Saving…" : "Set new password"}
        </Button>
      </form>
      <CardFooter>Link expired? <Link href="/forgot-password" className={linkClass}>Request a new one</Link></CardFooter>
    </div>
  );
}

/** A button, not an auto-submit: mail scanners that open links must not confirm. */
export function VerifyEmailForm({ token }: { token: string }) {
  const [state, formAction, pending] = useActionState(confirmEmailAction, INITIAL);
  return (
    <div className={card}>
      <form action={formAction} className="grid gap-4 px-5 py-5">
        <input type="hidden" name="token" value={token} />
        <FormStatus state={state} />
        {!state.done && (
          <Button type="submit" variant="primary" className="w-full" disabled={pending} aria-busy={pending}>
            <MailCheck aria-hidden className="size-4" />
            {pending ? "Confirming…" : "Confirm my email"}
          </Button>
        )}
      </form>
      <CardFooter><Link href="/" className={linkClass}>Go to FlowForge</Link></CardFooter>
    </div>
  );
}

export function VerifyEmailBanner({ email }: { email: string }) {
  const [state, formAction, pending] = useActionState(resendVerificationAction, INITIAL);
  return (
    <div role="region" aria-label="Email confirmation" className="border-b border-border bg-muted/60 px-4 py-2.5 md:px-8">
      <form action={formAction} className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
        <span>
          Confirm <strong>{email}</strong> to invite teammates. Check your inbox for the link.
        </span>
        {state.message || state.error ? (
          <span role="status" className={state.error ? "text-danger" : "text-muted-foreground"}>{state.error ?? state.message}</span>
        ) : (
          <Button type="submit" variant="ghost" className="h-7 px-2 text-xs" disabled={pending} aria-busy={pending}>
            {pending ? "Sending…" : "Resend link"}
          </Button>
        )}
      </form>
    </div>
  );
}
