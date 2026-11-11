"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Props = {
  token: string;
  currentUserEmail: string | null;
  emailMatches: boolean;
  requiresSignIn: boolean;
  invitation: {
    email: string;
    organizationName: string;
    role: "ADMIN" | "MEMBER";
    expiresAt: string;
  } | null;
};

export function AcceptInvitationForm({
  token,
  currentUserEmail,
  emailMatches,
  requiresSignIn,
  invitation,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const accept = () => {
    if (!token) return;
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      try {
        const response = await fetch("/api/invitations/accept", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token }),
        });
        const body = (await response.json().catch(() => null)) as
          | { error?: string; organizationId?: string }
          | null;
        if (!response.ok) {
          setError(body?.error ?? "Could not accept this invitation.");
          return;
        }
        setSuccess("You have joined the organization.");
        router.refresh();
      } catch {
        setError("Could not accept this invitation.");
      }
    });
  };

  if (!invitation) {
    return (
      <main className="mx-auto mt-16 w-full max-w-lg px-4">
        <Card>
          <CardHeader>
            <CardTitle>Invalid invitation</CardTitle>
            <CardDescription>
              This invitation is invalid, expired or already used.
            </CardDescription>
          </CardHeader>
        </Card>
      </main>
    );
  }

  if (requiresSignIn) {
    const from = encodeURIComponent(`/invitations/accept?token=${token}`);
    return (
      <main className="mx-auto mt-16 w-full max-w-lg px-4">
        <Card>
          <CardHeader>
            <CardTitle>Accept invitation</CardTitle>
            <CardDescription>
              Join {invitation.organizationName} on FlowForge.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              You have been invited as {invitation.role === "ADMIN" ? "an admin" : "a member"}.
              Sign in or create an account with {invitation.email} first.
            </p>
          </CardContent>
          <CardFooter className="gap-2">
            <Link
              href={`/login?from=${from}`}
              className="inline-flex h-9 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground"
            >
              Sign in
            </Link>
            <Link
              href={`/signup?from=${from}`}
              className="inline-flex h-9 items-center rounded-md border border-border px-3 text-sm font-medium"
            >
              Create account
            </Link>
          </CardFooter>
        </Card>
      </main>
    );
  }

  return (
    <main className="mx-auto mt-16 w-full max-w-lg px-4">
      <Card>
        <CardHeader>
          <CardTitle>Accept invitation</CardTitle>
          <CardDescription>
            Join {invitation.organizationName} on FlowForge.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-2 text-sm">
            <p>
              <span className="font-medium">Email:</span> {invitation.email}
            </p>
            <p>
              <span className="font-medium">Role:</span>{" "}
              {invitation.role === "ADMIN" ? "Admin" : "Member"}
            </p>
            <p>
              <span className="font-medium">Signed in as:</span>{" "}
              {currentUserEmail}
            </p>
          </div>
          {!emailMatches ? (
            <p role="alert" className="mt-3 text-sm text-destructive">
              This invitation belongs to a different email address. Sign in as
              {invitation.email}.
            </p>
          ) : null}
          {error ? (
            <p role="alert" className={cn("mt-3 text-sm text-destructive")}>
              {error}
            </p>
          ) : null}
          {success ? (
            <p role="status" className="mt-3 text-sm text-emerald-600">
              {success}
            </p>
          ) : null}
        </CardContent>
        <CardFooter>
          <Button
            type="button"
            variant="primary"
            disabled={isPending || !emailMatches}
            onClick={accept}
          >
            {isPending ? "Accepting..." : "Accept invitation"}
          </Button>
        </CardFooter>
      </Card>
    </main>
  );
}
