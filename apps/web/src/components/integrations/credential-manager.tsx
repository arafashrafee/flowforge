"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { CredentialMetadata, CredentialType } from "@flowforge/validation";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

type Props = { initialCredentials: CredentialMetadata[] };

const TYPE_LABEL: Record<CredentialType, string> = {
  BEARER_TOKEN: "Bearer token",
  API_KEY_HEADER: "API key header",
};

const selectClass =
  "h-9 rounded-lg border border-border bg-card px-3 text-sm outline-none transition focus-visible:ring-2 focus-visible:ring-accent";

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString() : "—";
}

async function readError(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: string; issues?: { message: string }[] } | null;
  return body?.issues?.[0]?.message ?? body?.error ?? fallback;
}

/**
 * Admin credential management. Secret inputs are cleared as soon as a request
 * is sent; responses carry metadata only, so no plaintext is ever re-rendered.
 */
export function CredentialManager({ initialCredentials }: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [credentials, setCredentials] = useState(initialCredentials);
  const [name, setName] = useState("");
  const [type, setType] = useState<CredentialType>("BEARER_TOKEN");
  const [headerName, setHeaderName] = useState("");
  const [secret, setSecret] = useState("");
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [rotateSecret, setRotateSecret] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const reset = () => { setError(null); setSuccess(null); };

  const create = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    reset();
    const payload = type === "API_KEY_HEADER"
      ? { type, name: name.trim(), headerName: headerName.trim(), secret }
      : { type, name: name.trim(), secret };
    setSecret("");
    startTransition(async () => {
      try {
        const response = await fetch("/api/organization/credentials", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!response.ok) {
          setError(await readError(response, "Could not save the credential."));
          return;
        }
        const body = (await response.json()) as { credential: CredentialMetadata };
        setCredentials((current) => [...current, body.credential].sort((a, b) => a.name.localeCompare(b.name)));
        setName("");
        setHeaderName("");
        setSuccess("Credential saved. The secret is encrypted and cannot be viewed again.");
        router.refresh();
      } catch {
        setError("Could not save the credential.");
      }
    });
  };

  const rotate = (event: React.FormEvent<HTMLFormElement>, credentialId: string) => {
    event.preventDefault();
    reset();
    const payload = { secret: rotateSecret };
    setRotateSecret("");
    startTransition(async () => {
      try {
        const response = await fetch(`/api/organization/credentials/${credentialId}/rotate`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!response.ok) {
          setError(await readError(response, "Could not rotate the secret."));
          return;
        }
        const body = (await response.json()) as { credential: CredentialMetadata };
        setCredentials((current) => current.map((item) => (item.id === credentialId ? body.credential : item)));
        setRotatingId(null);
        setSuccess("Secret rotated.");
      } catch {
        setError("Could not rotate the secret.");
      }
    });
  };

  const remove = (credential: CredentialMetadata) => {
    if (!window.confirm(`Delete "${credential.name}"? Workflows that use it will fail until updated.`)) return;
    reset();
    startTransition(async () => {
      try {
        const response = await fetch(`/api/organization/credentials/${credential.id}`, { method: "DELETE" });
        if (!response.ok) {
          setError(await readError(response, "Could not delete the credential."));
          return;
        }
        setCredentials((current) => current.filter((item) => item.id !== credential.id));
        setSuccess("Credential deleted.");
        router.refresh();
      } catch {
        setError("Could not delete the credential.");
      }
    });
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Credentials</CardTitle>
            <CardDescription>
              {credentials.length === 0
                ? "No credentials yet."
                : `${credentials.length} credential${credentials.length === 1 ? "" : "s"} in this workspace.`}
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="pt-2">
          {error ? <p role="alert" className="mb-3 text-xs text-destructive">{error}</p> : null}
          {success ? <p role="status" className="mb-3 text-xs text-emerald-600">{success}</p> : null}
          {credentials.length === 0 ? null : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Name</th>
                    <th className="py-2 pr-3 font-medium">Type</th>
                    <th className="py-2 pr-3 font-medium">Secret</th>
                    <th className="py-2 pr-3 font-medium">Last rotated</th>
                    <th className="py-2 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {credentials.map((credential) => (
                    <tr key={credential.id} className="border-b border-border/70 align-top last:border-b-0">
                      <td className="py-2 pr-3">
                        <p className="font-medium">{credential.name}</p>
                        <p className="font-mono text-[11px] text-muted-foreground">{credential.id}</p>
                      </td>
                      <td className="py-2 pr-3">
                        <Badge variant="outline">{TYPE_LABEL[credential.type]}</Badge>
                        {credential.headerName ? (
                          <p className="mt-1 font-mono text-[11px] text-muted-foreground">{credential.headerName}</p>
                        ) : null}
                      </td>
                      <td className="py-2 pr-3"><Badge variant="success">Encrypted</Badge></td>
                      <td className="py-2 pr-3 text-xs text-muted-foreground">{formatDate(credential.rotatedAt ?? credential.createdAt)}</td>
                      <td className="py-2 text-right">
                        {rotatingId === credential.id ? (
                          <form className="flex justify-end gap-2" onSubmit={(event) => rotate(event, credential.id)}>
                            <Input
                              type="password"
                              aria-label={`New secret for ${credential.name}`}
                              autoComplete="off"
                              value={rotateSecret}
                              onChange={(event) => setRotateSecret(event.target.value)}
                              className="h-8 w-40"
                            />
                            <Button type="submit" size="sm" variant="primary" disabled={isPending || rotateSecret.length === 0}>Save</Button>
                            <Button type="button" size="sm" variant="ghost" onClick={() => { setRotatingId(null); setRotateSecret(""); }}>Cancel</Button>
                          </form>
                        ) : (
                          <div className="flex justify-end gap-2">
                            <Button type="button" size="sm" variant="outline" disabled={isPending}
                              onClick={() => { reset(); setRotateSecret(""); setRotatingId(credential.id); }}>
                              Rotate
                            </Button>
                            <Button type="button" size="sm" variant="danger" disabled={isPending} onClick={() => remove(credential)}>
                              Delete
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Add credential</CardTitle>
            <CardDescription>Encrypted with envelope encryption before it is stored.</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="pt-2">
          <form className="grid gap-3" onSubmit={create}>
            <label className="grid gap-1.5">
              <span className="text-xs font-medium">Name</span>
              <Input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} required />
            </label>
            <label className="grid gap-1.5">
              <span className="text-xs font-medium">Type</span>
              <select value={type} onChange={(event) => setType(event.target.value as CredentialType)} className={selectClass}>
                <option value="BEARER_TOKEN">{TYPE_LABEL.BEARER_TOKEN}</option>
                <option value="API_KEY_HEADER">{TYPE_LABEL.API_KEY_HEADER}</option>
              </select>
            </label>
            {type === "API_KEY_HEADER" ? (
              <label className="grid gap-1.5">
                <span className="text-xs font-medium">Header name</span>
                <Input value={headerName} maxLength={64} placeholder="X-API-Key"
                  onChange={(event) => setHeaderName(event.target.value)} required />
              </label>
            ) : null}
            <label className="grid gap-1.5">
              <span className="text-xs font-medium">Secret</span>
              <Input type="password" autoComplete="off" value={secret} maxLength={4096}
                onChange={(event) => setSecret(event.target.value)} required />
              <span className="text-[11px] text-muted-foreground">Write-only. It will not be shown again.</span>
            </label>
            <Button type="submit" variant="primary" disabled={isPending}>Save credential</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
