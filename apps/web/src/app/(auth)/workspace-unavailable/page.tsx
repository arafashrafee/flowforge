import { connection } from "next/server";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { signOutAction } from "@/app/actions/auth";
import { AuthBrand } from "@/components/auth/auth-bits";
import { Button } from "@/components/ui/button";
import { findCurrentOrganizationContext } from "@/lib/server/auth-service";

export const metadata = { title: "Workspace access unavailable" };
export const instant = false;

/** Protected recovery outside the dashboard: no tenant payload or inferred access. */
export default async function WorkspaceUnavailablePage() {
  await connection();
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) redirect("/login");
  if (await findCurrentOrganizationContext(userId)) redirect("/");

  return (
    <section className="grid w-full max-w-sm gap-5" aria-label="Workspace access recovery">
      <AuthBrand title="No workspace access" description="You do not currently have access to a workspace." />
      <p className="text-sm text-muted-foreground">
        Ask a workspace administrator for an invitation, or sign out to use another account.
      </p>
      <form action={signOutAction}>
        <Button type="submit">Sign out</Button>
      </form>
    </section>
  );
}
