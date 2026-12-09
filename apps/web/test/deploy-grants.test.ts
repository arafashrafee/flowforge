import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The production migrate job applies ops/deploy/grants.sql after every
 * migration. A table missing from it would leave the runtime role without
 * access and break the deployed app, so every Prisma model must appear there.
 */
// Vitest runs with apps/web as the working directory.
const root = resolve(process.cwd(), "../..");
const schema = readFileSync(resolve(root, "packages/db/prisma/schema.prisma"), "utf8");
const grants = readFileSync(resolve(root, "ops/deploy/grants.sql"), "utf8");

describe("production runtime-role grants", () => {
  const models = [...schema.matchAll(/^model (\w+) \{/gm)].map((match) => match[1]);

  it("finds the Prisma models", () => {
    expect(models.length).toBeGreaterThan(10);
  });

  it.each(models)("grants the runtime role access to %s", (model) => {
    expect(grants).toContain(`"${model}"`);
  });

  it("grants only to the runtime and maintenance roles, never ALL or ownership", () => {
    const grantees = [...grants.matchAll(/\bTO (\w+)/g)].map((match) => match[1]);
    expect(new Set(grantees)).toEqual(new Set(["flowforge_app", "flowforge_maint"]));
    expect(grants).not.toMatch(/GRANT ALL|ALTER .* OWNER|SUPERUSER/i);
  });

  it("gives the runtime role no DELETE on the retention ledgers", () => {
    const runtimeGrants = grants.split("\n").join(" ").split(";").filter((statement) => /TO flowforge_app\b/.test(statement));
    for (const statement of runtimeGrants) {
      if (/"HttpAdmission"|"ManualExecutionReceipt"/.test(statement)) expect(statement).not.toMatch(/DELETE/);
    }
  });

  it("limits the maintenance role to the two ledgers and execution status", () => {
    const maintGrants = grants.split("\n").join(" ").split(";").filter((statement) => /TO flowforge_maint\b/.test(statement));
    expect(maintGrants.map((statement) => statement.replace(/\s+/g, " ").trim().replace(/^.*?GRANT/, "GRANT"))).toEqual([
      "GRANT USAGE ON SCHEMA public TO flowforge_maint",
      'GRANT SELECT, DELETE ON "ManualExecutionReceipt", "HttpAdmission" TO flowforge_maint',
      'GRANT SELECT ("id", "organizationId", "status") ON "WorkflowExecution" TO flowforge_maint',
    ]);
  });
});
