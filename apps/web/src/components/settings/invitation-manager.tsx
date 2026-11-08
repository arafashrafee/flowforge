"use client";

import { useState, useTransition, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type Invitation = {
  id: string;
  email: string;
  role: string;
  status: string;
  expiresAt: string | Date;
  createdAt: string | Date;
};

type Props = {
  canManage: boolean;
  initialInvitations: Invitation[];
};

export function InvitationManager({ canManage, initialInvitations }: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"ADMIN" | "MEMBER">("MEMBER");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [invitations, setInvitations] = useState(initialInvitations);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);


  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (!canManage) return null;

  const sendInvitation = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    const trimmed = email.trim();
    if (!trimmed) {
      setError("Email is required.");
      return;
    }

    startTransition(async () => {
      try {
        const response = await fetch("/api/organization/invitations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: trimmed, role }),
        });
        const body = (await response.json().catch(() => null)) as
          | { error?: string; emailSent?: boolean; invitation?: Invitation }
          | null;

        if (!response.ok) {
          setError(body?.error ?? "Could not send the invitation.");
          return;
        }

        if (body?.emailSent === false) {
          setError("Invitation created, but email delivery failed. Please try again.");
        } else {
          setSuccess("Invitation sent.");
        }

        if (body?.invitation) {
          setInvitations((current) => [body.invitation!, ...current]);
        }
        setEmail("");
        setOpen(false);
        router.refresh();
      } catch {
        setError("Could not send the invitation.");
      }
    });
  };

  const revoke = (invitationId: string) => {
    if (!window.confirm("Revoke this pending invitation?")) return;
    setError(null);
    setSuccess(null);
    setRevokingId(invitationId);
    startTransition(async () => {
      try {
        const response = await fetch(`/api/organization/invitations/${invitationId}`, {
          method: "DELETE",
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          setError(body?.error ?? "Could not revoke the invitation.");
          return;
        }
        setInvitations((current) =>
          current.filter((invitation) => invitation.id !== invitationId),
        );
        setSuccess("Invitation revoked.");
        router.refresh();
      } catch {
        setError("Could not revoke the invitation.");
      } finally {
        setRevokingId(null);
      }
    });
  };

  const resend = (invitationId: string) => {
    setError(null);
    setSuccess(null);
    setResendingId(invitationId);
    startTransition(async () => {
      try {
        const response = await fetch(`/api/organization/invitations/${invitationId}/resend`, {
          method: "POST",
        });
        const body = (await response.json().catch(() => null)) as
          | { error?: string; emailSent?: boolean; invitation?: Invitation }
          | null;
        if (!response.ok) {
          setError(body?.error ?? "Could not resend the invitation.");
          return;
        }
        if (body?.emailSent === false) {
          setError("Invitation was reissued, but email delivery failed.");
        } else {
          setSuccess("Invitation resent.");
        }
        if (body?.invitation) {
          setInvitations((current) =>
            current.map((invitation) =>
              invitation.id === invitationId ? body.invitation! : invitation,
            ),
          );
        }
        router.refresh();
      } catch {
        setError("Could not resend the invitation.");
      } finally {
        setResendingId(null);
      }
    });
  };

  return (
    <>
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Pending invitations</CardTitle>
            <CardDescription>
              {invitations.length === 0
                ? "No pending invitations."
                : `${invitations.length} pending invitation${invitations.length === 1 ? "" : "s"}.`}
            </CardDescription>
          </div>
          <Button type="button" variant="primary" onClick={() => setOpen(true)}>
            Invite member
          </Button>
        </CardHeader>
        <CardContent className="pt-2">
          {error ? (
            <p role="alert" className="mb-3 text-xs text-destructive">
              {error}
            </p>
          ) : null}
          {success ? (
            <p role="status" className="mb-3 text-xs text-emerald-600">
              {success}
            </p>
          ) : null}
          {invitations.length === 0 ? null : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Email</th>
                    <th className="py-2 pr-3 font-medium">Role</th>
                    <th className="py-2 pr-3 font-medium">Expires</th>
                    <th className="py-2 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {invitations.map((invitation) => (
                    <tr key={invitation.id} className="border-b border-border/70 last:border-b-0">
                      <td className="py-2 pr-3">{invitation.email}</td>
                      <td className="py-2 pr-3">
                        <Badge variant={invitation.role === "ADMIN" ? "success" : "neutral"}>
                          {invitation.role === "ADMIN" ? "Admin" : "Member"}
                        </Badge>
                      </td>
                      <td className="py-2 pr-3 text-muted-foreground">
                        {new Date(invitation.expiresAt).toLocaleDateString()}
                      </td>
                      <td className="py-2 text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isPending}
                          onClick={() => resend(invitation.id)}
                        >
                          {resendingId === invitation.id ? "Resending..." : "Resend"}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isPending}
                          onClick={() => revoke(invitation.id)}
                        >
                          {revokingId === invitation.id ? "Revoking..." : "Revoke"}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {open ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="invite-member-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl">
            <h2 id="invite-member-title" className="text-sm font-semibold">
              Invite member
            </h2>
            <form className="mt-4 grid gap-3" onSubmit={sendInvitation}>
              <label className="grid gap-1.5">
                <span className="text-xs font-medium">Email</span>
                <Input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  autoFocus
                  required
                />
              </label>
              <label className="grid gap-1.5">
                <span className="text-xs font-medium">Role</span>
                <select
                  value={role}
                  onChange={(event) => setRole(event.target.value as "ADMIN" | "MEMBER")}
                  className="h-10 rounded-lg border border-border bg-card px-3 text-sm"
                >
                  <option value="MEMBER">Member</option>
                  <option value="ADMIN">Admin</option>
                </select>
              </label>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={isPending}>
                  {isPending ? "Sending..." : "Send invitation"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}
