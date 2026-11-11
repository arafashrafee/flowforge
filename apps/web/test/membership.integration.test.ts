import "./integration/bootstrap";

import { afterAll, describe, expect, it } from "vitest";

import { testDatabaseUrl } from "./integration/database";
import { clearAuthRateLimits } from "@/lib/server/rate-limit";

process.env.DATABASE_URL = testDatabaseUrl();

const { db } = await import("@flowforge/db");
const REDIS_URL = process.env.REDIS_URL;

const BASE_URL = "http://127.0.0.1:3100";

const trackedEmails: string[] = [];
const trackedOrganizationIds: string[] = [];

function randomEmail(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}@integration.flowforge.test`;
}

afterAll(async () => {
  await db.user.deleteMany({ where: { email: { in: trackedEmails } } });
  await db.organization.deleteMany({ where: { id: { in: trackedOrganizationIds } } });
});

async function postRegister(payload: unknown): Promise<Response> {
  if (REDIS_URL) await clearAuthRateLimits(REDIS_URL);
  return fetch(`${BASE_URL}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    redirect: "manual",
  });
}

describe("organization membership foundation (1B-A1)", () => {
  it("creates an ADMIN OrganizationMember row during registration", async () => {
    const payload = {
      email: randomEmail("member"),
      password: "integration-check-horse-battery",
      name: "Integration",
    };

    const response = await postRegister(payload);
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      user: { id: string; organizationId: string; role: string };
    };
    trackedEmails.push(payload.email);
    trackedOrganizationIds.push(body.user.organizationId);

    const memberships = await db.organizationMember.findMany({
      where: { userId: body.user.id },
    });
    expect(memberships).toHaveLength(1);
    expect(memberships[0]?.userId).toBe(body.user.id);
    expect(memberships[0]?.organizationId).toBe(body.user.organizationId);
    expect(memberships[0]?.role).toBe("ADMIN");

    // Every user should keep a membership for its organization after this.
    const membershipCount = await db.organizationMember.count({
      where: { userId: body.user.id, organizationId: body.user.organizationId },
    });
    expect(membershipCount).toBe(1);
  });

  it("rolls back the transaction on duplicate email", async () => {
    const payload = {
      email: randomEmail("duplicate-member"),
      password: "integration-check-horse-battery",
      name: "Integration",
    };

    const first = await postRegister(payload);
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { user: { id: string; organizationId: string } };
    trackedEmails.push(payload.email);
    trackedOrganizationIds.push(firstBody.user.organizationId);

    const beforeMembers = await db.organizationMember.count({
      where: { userId: firstBody.user.id },
    });
    expect(beforeMembers).toBe(1);

    const duplicate = await postRegister(payload);
    expect(duplicate.status).toBe(409);

    const users = await db.user.findMany({ where: { email: payload.email } });
    expect(users).toHaveLength(1);

    const afterMembers = await db.organizationMember.count({
      where: { userId: firstBody.user.id },
    });
    expect(afterMembers).toBe(beforeMembers);
  });

  it("enforces the unique user/organization membership constraint", async () => {
    const payload = {
      email: randomEmail("unique-member"),
      password: "integration-check-horse-battery",
      name: "Integration",
    };

    const response = await postRegister(payload);
    expect(response.status).toBe(201);
    const body = (await response.json()) as { user: { id: string; organizationId: string } };
    trackedEmails.push(payload.email);
    trackedOrganizationIds.push(body.user.organizationId);

    await expect(
      db.organizationMember.create({
        data: {
          userId: body.user.id,
          organizationId: body.user.organizationId,
          role: "MEMBER",
        },
      }),
    ).rejects.toThrow();
  });

  it("backfills one membership for each user found in the migrated database", async () => {
    // This is a structural assertion: every User row should have at least one
    // membership after the initial migration backfill SQL has run.
    const users = await db.user.findMany({ select: { id: true, organizationId: true } });
    for (const user of users) {
      const count = await db.organizationMember.count({
        where: { userId: user.id, organizationId: user.organizationId },
      });
      expect(count).toBeGreaterThanOrEqual(1);
    }
  });
});
