"use client";

import { useTransition, useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";

type Member = {
  id: string;
  role: string;
  createdAt: Date;
  user: { id: string; name: string | null; email: string };
};

type Props = {
  members: Member[];
  currentUserId: string;
  canManage: boolean;
};


function clientInitials(name: string | null, email: string): string {
  const source = (name ?? email).trim();
  const tokens = source.split(/[\s._@-]+/).filter((token) => token.length > 0);
  if (tokens.length === 0) return "?";
  const [first, ...rest] = tokens;
  if (rest.length === 0) return first!.slice(0, 2).toUpperCase();
  const last = rest[rest.length - 1]!;
  return `${first![0] ?? ""}${last[0] ?? ""}`.toUpperCase() || "?";
}

export function TeamDirectory({ members, currentUserId, canManage }: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [activeMemberId, setActiveMemberId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [memberToRemove, setMemberToRemove] = useState<Member | null>(null);
  const modalButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!memberToRemove) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMemberToRemove(null);
    };
    window.addEventListener("keydown", onKeyDown);
    modalButtonRef.current?.focus();
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [memberToRemove]);

  const updateRole = (memberId: string, role: "ADMIN" | "MEMBER") => {
    setError(null);
    setSuccess(null);
    setActiveMemberId(memberId);
    startTransition(async () => {
      try {
        const response = await fetch(`/api/organization/members/${memberId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ role }),
        });
        const body = (await response.json().catch(() => null)) as
          | { error?: string }
          | null;
        if (!response.ok) {
          setError(body?.error ?? "Could not update role.");
          return;
        }
        setSuccess("Member role updated.");
        router.refresh();
      } catch {
        setError("Could not update role.");
      } finally {
        setActiveMemberId(null);
      }
    });
  };

  const remove = (member: Member) => {
    setMemberToRemove(null);
    setError(null);
    setSuccess(null);
    setActiveMemberId(member.id);
    startTransition(async () => {
      try {
        const response = await fetch(`/api/organization/members/${member.id}`, {
          method: "DELETE",
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as
            | { error?: string }
            | null;
          setError(body?.error ?? "Could not remove member.");
          return;
        }
        setSuccess("Member removed.");
        router.refresh();
      } catch {
        setError("Could not remove member.");
      } finally {
        setActiveMemberId(null);
      }
    });
  };

  const busy = isPending;

  return (
    <>
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Team directory</CardTitle>
            <CardDescription>
              {members.length} member{members.length === 1 ? "" : "s"} in this
              organization.
            </CardDescription>
          </div>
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
          {members.length === 0 ? (
            <p className="text-sm text-muted-foreground">No members found.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Member</th>
                    <th className="py-2 pr-3 font-medium">Email</th>
                    <th className="py-2 pr-3 font-medium">Role</th>
                    {canManage ? (
                      <th className="py-2 pr-3 font-medium">Update role</th>
                    ) : null}
                    <th className="py-2 font-medium">Joined</th>
                    {canManage ? (
                      <th className="py-2 text-right font-medium">Actions</th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {members.map((member) => {
                    const isSelf = member.user.id === currentUserId;
                    const rowBusy = busy && activeMemberId === member.id;
                    return (
                      <tr
                        key={member.id}
                        className="border-b border-border/70 last:border-b-0"
                      >
                        <td className="py-2 pr-3">
                          <div className="flex items-center gap-2">
                            <span
                              aria-hidden
                              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium"
                            >
                              {clientInitials(member.user.name, member.user.email)}
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate font-medium">
                                {member.user.name ?? member.user.email}
                              </span>
                              {isSelf ? (
                                <span className="block text-[11px] text-muted-foreground">
                                  You
                                </span>
                              ) : null}
                            </span>
                          </div>
                        </td>
                        <td className="py-2 pr-3 text-muted-foreground">
                          {member.user.email}
                        </td>
                        <td className="py-2 pr-3">
                          <Badge
                            variant={
                              member.role === "ADMIN" ? "success" : "neutral"
                            }
                          >
                            {member.role === "ADMIN" ? "Admin" : "Member"}
                          </Badge>
                        </td>
                        {canManage ? (
                          <td className="py-2 pr-3">
                            <select
                              aria-label={`Role for ${member.user.name ?? member.user.email}`}
                              value={member.role}
                              disabled={busy || isSelf}
                              onChange={(event) =>
                                updateRole(member.id, event.target.value as "ADMIN" | "MEMBER")
                              }
                              className="rounded-md border border-border bg-card px-2 py-1 text-xs"
                            >
                              <option value="ADMIN">Admin</option>
                              <option value="MEMBER">Member</option>
                            </select>
                          </td>
                        ) : null}
                        <td className="py-2 text-muted-foreground">
                          {new Date(member.createdAt).toLocaleDateString()}
                        </td>
                        {canManage ? (
                          <td className="py-2 text-right">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={busy || isSelf}
                              onClick={() => setMemberToRemove(member)}
                            >
                              {rowBusy ? "Working..." : "Remove"}
                            </Button>
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {memberToRemove ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="remove-member-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-xl border border-border bg-card p-5 shadow-xl">
            <h2 id="remove-member-title" className="text-sm font-semibold">
              Remove member?
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Remove {memberToRemove.user.name ?? memberToRemove.user.email} from
              this organization? They will lose access immediately.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setMemberToRemove(null)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                autoFocus
                variant="primary"
                disabled={isPending}
                onClick={() => remove(memberToRemove)}
              >
                Remove member
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
