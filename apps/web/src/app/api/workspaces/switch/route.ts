import { NextRequest, NextResponse } from "next/server";
import { z } from "@flowforge/validation";

import { auth } from "@/auth";
import { db } from "@flowforge/db";

const schema = z.object({
  organizationId: z.string().uuid(),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation failed." }, { status: 400 });
  }

  const membership = await db.organizationMember.findUnique({
    where: {
      userId_organizationId: {
        userId,
        organizationId: parsed.data.organizationId,
      },
    },
    select: { id: true },
  });

  if (!membership) {
    return NextResponse.json({ error: "Workspace not found." }, { status: 404 });
  }

  try {
    await db.$transaction(
      async (tx) => {
        const liveMembership = await tx.organizationMember.findUnique({
          where: {
            userId_organizationId: {
              userId,
              organizationId: parsed.data.organizationId,
            },
          },
          select: { id: true },
        });
        if (!liveMembership) throw new Error("MEMBERSHIP_REVOKED");

        await tx.user.update({
          where: { id: userId },
          data: { activeOrganizationId: parsed.data.organizationId },
        });
      },
      { isolationLevel: "Serializable" },
    );
  } catch {
    return NextResponse.json({ error: "Workspace not found." }, { status: 404 });
  }

  return NextResponse.json({
    organizationId: parsed.data.organizationId,
  });
}
