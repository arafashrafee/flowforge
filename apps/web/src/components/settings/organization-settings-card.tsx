"use client";

import { useTransition, useState } from "react";

import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Organization = { id: string; name: string };

type Props = {
  organization: Organization;
  role: "ADMIN" | "MEMBER";
};

export function OrganizationSettingsCard({ organization, role }: Props) {
  const [name, setName] = useState(organization.name);
  const [savedName, setSavedName] = useState(organization.name);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const isAdmin = role === "ADMIN";
  const hasUnsavedChanges = name.trim() !== savedName;

  const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isAdmin) return;
    setError(null);
    setSuccess(null);

    const trimmed = name.trim();
    if (trimmed.length === 0 || trimmed.length > 80) {
      setError("Organization name must be 1 to 80 characters.");
      return;
    }

    startTransition(async () => {
      try {
        const response = await fetch("/api/organization", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: trimmed }),
        });
        const body = (await response.json().catch(() => null)) as
          | { error?: string; organization?: { name?: string } }
          | null;

        if (!response.ok) {
          setError(body?.error ?? "Could not update the organization.");
          return;
        }

        const updatedName = body?.organization?.name ?? trimmed;
        setName(updatedName);
        setSavedName(updatedName);
        setSuccess("Organization updated.");
      } catch {
        setError("Could not update the organization.");
      }
    });
  };

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Organization</CardTitle>
          <CardDescription>
            Identity for your current workspace.
          </CardDescription>
        </div>
        <Badge variant={isAdmin ? "success" : "neutral"}>
          {isAdmin ? "Admin" : "Member"}
        </Badge>
      </CardHeader>
      <CardContent>
        <form id="organization-settings-form" className="grid gap-4" onSubmit={onSubmit}>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium">Workspace name</span>
            <Input
              value={name}
              disabled={!isAdmin || isPending}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {!isAdmin ? (
            <p className="text-xs text-muted-foreground">
              Only organization administrators can change this name.
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          {success ? (
            <p role="status" className="text-xs text-emerald-600">
              {success}
            </p>
          ) : null}
        </form>
      </CardContent>
      <CardFooter>
        {isAdmin ? (
          <Button
            type="submit"
            form="organization-settings-form"
            variant="primary"
            disabled={isPending || !hasUnsavedChanges}
          >
            {isPending ? "Saving..." : "Save changes"}
          </Button>
        ) : (
          <span className="text-[11px] text-muted-foreground">
            Read-only for members.
          </span>
        )}
      </CardFooter>
    </Card>
  );
}
