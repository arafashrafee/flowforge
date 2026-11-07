import { fileURLToPath } from "node:url";

/**
 * URL helpers for the isolated integration-test database.
 *
 * The integration suite runs against `flowforge_test` — a SEPARATE Postgres
 * database created from the same credentials as the development one. Nothing
 * here ever resets or truncates the development database: tests only clean up
 * the rows they created, inside the test database.
 */

const ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

export const TEST_DB_NAME = "flowforge_test";
export const ADMIN_DB_NAME = "postgres";

/** Unquoted container/service name used by the repo's docker-compose.yml. */
export const POSTGRES_CONTAINER = "flowforge-postgres-1";

// Never echo credentials into logs/errors.
const REDACTED = "<redacted>";

function replaceDatabaseName(source: string | undefined, dbName: string): string {
  if (!source) {
    throw new Error(
      "DATABASE_URL is not set — integration bootstrap must load the repo .env files first.",
    );
  }
  const url = new URL(source);
  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.length === 0) {
    throw new Error(`DATABASE_URL has no database name: ${REDACTED}`);
  }
  segments[segments.length - 1] = dbName;
  url.pathname = `/${segments.join("/")}`;
  return url.toString();
}

/** URL of the isolated test database (same host/user/password as development). */
export function testDatabaseUrl(): string {
  return replaceDatabaseName(process.env.DATABASE_URL, TEST_DB_NAME);
}

/** URL to the server's default maintenance database (for CREATE DATABASE). */
export function adminDatabaseUrl(): string {
  const admin = new URL(replaceDatabaseName(process.env.DATABASE_URL, ADMIN_DB_NAME));
  // Schema param belongs to Prisma, not psql/pg clients.
  admin.searchParams.delete("schema");
  return admin.toString();
}

export { ROOT };
