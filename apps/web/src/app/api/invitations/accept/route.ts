import { NextResponse } from "next/server";
import { z } from "@flowforge/validation";

import { auth } from "@/auth";
import { db } from "@flowforge/db";
import { consumeRateLimit, rateLimitedResponse } from "@/lib/server/rate-limit";
import {
  acceptOrganizationInvitation,
} from "@/lib/server/repositories/organizations";

const schema = z.object({
  token: z.string().min(40).max(200),
});

export async function POST(request: Request): Promise<Response> {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const user = await db.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true },
  });
  if (!user) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const rate = await consumeRateLimit("inviteAccept", userId);
  if (!rate.allowed) return rateLimitedResponse(rate.retryAfterSeconds);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid invitation token." }, { status: 400 });
  }

  const result = await acceptOrganizationInvitation(
    parsed.data.token,
    userId,
    user.email,
  );

  if (!result.ok) {
    const message =
      result.reason === "invalid"
        ? "Invitation not found."
        : result.reason === "expired"
          ? "This invitation has expired."
          : result.reason === "revoked"
            ? "This invitation has been revoked."
            : result.reason === "already_used"
              ? "This invitation has already been used."
              : result.reason === "email_mismatch"
                ? "This invitation belongs to a different email address."
                : "Invitation could not be accepted.";

    const status =
      result.reason === "email_mismatch" ? 403 : 404;
    return NextResponse.json({ error: message }, { status });
  }

  return NextResponse.json(
    { organizationId: result.organizationId, role: result.role },
    { status: 200 },
  );
}
