import { NextResponse } from "next/server";

import { auth } from "@/auth";
import { db } from "@flowforge/db";

export async function GET(): Promise<NextResponse> {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const memberships = await db.organizationMember.findMany({
    where: { userId },
    orderBy: [{ createdAt: "asc" }],
    select: {
      role: true,
      organization: {
        select: { id: true, name: true, updatedAt: true },
      },
    },
  });

  const user = await db.user.findUnique({
    where: { id: userId },
    select: { activeOrganizationId: true },
  });

  const workspaces = memberships.map((membership) => ({
    id: membership.organization.id,
    name: membership.organization.name,
    role: membership.role,
    isActive: membership.organization.id === user?.activeOrganizationId,
  }));

  return NextResponse.json({ workspaces });
}
