import { PrismaClient } from "@flowforge/db";
import { TEST_DB_NAME, testDatabaseOwnerUrl, testDatabaseUrl } from "./database";

const identifier = (value: string) => `"${value.replaceAll('"', '""')}"`;
const literal = (value: string) => `E'${value.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;

/** Provision only the ephemeral GitHub service; never change local cluster roles. */
export async function ensureTestRuntimeRole(): Promise<void> {
  if (process.env.GITHUB_ACTIONS !== "true") return;

  const runtimeUrl = new URL(testDatabaseUrl());
  const ownerUrl = new URL(testDatabaseOwnerUrl());
  const username = decodeURIComponent(runtimeUrl.username);
  const password = decodeURIComponent(runtimeUrl.password);
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(ownerUrl.hostname) ||
    runtimeUrl.host !== ownerUrl.host ||
    runtimeUrl.pathname !== `/${TEST_DB_NAME}` || ownerUrl.pathname !== `/${TEST_DB_NAME}` ||
    !username || !password || runtimeUrl.username === ownerUrl.username
  ) {
    throw new Error("CI test provisioning requires separate runtime and owner roles on the same local test service.");
  }

  const owner = new PrismaClient({ datasources: { db: { url: ownerUrl.toString() } } });
  const runtime = new PrismaClient({ datasources: { db: { url: runtimeUrl.toString() } } });
  try {
    const roles = await owner.$queryRaw<{ rolcanlogin: boolean; rolsuper: boolean; rolcreatedb: boolean; rolcreaterole: boolean; rolreplication: boolean; rolbypassrls: boolean; member: boolean }[]>`
      SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls,
        EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid) AS member
      FROM pg_roles WHERE rolname = ${username}
    `;
    if (roles.length === 0) {
      // PostgreSQL DDL cannot bind identifiers/passwords; escape both explicitly.
      // Never log this statement or propagate driver errors containing it.
      await owner.$executeRawUnsafe(`CREATE ROLE ${identifier(username)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD ${literal(password)}`);
    } else {
      const role = roles[0];
      if (!role.rolcanlogin || role.rolsuper || role.rolcreatedb || role.rolcreaterole || role.rolreplication || role.rolbypassrls || role.member) {
        throw new Error("Unexpected runtime role privileges.");
      }
    }
    const role = identifier(username);
    await owner.$executeRawUnsafe(`REVOKE CONNECT, TEMPORARY ON DATABASE "flowforge_test" FROM PUBLIC`);
    await owner.$executeRawUnsafe(`GRANT CONNECT ON DATABASE "flowforge_test" TO ${role}`);
    await owner.$executeRawUnsafe(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`);
    await owner.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO ${role}`);
    const tables = await owner.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
    `;
    for (const { tablename } of tables) {
      if (tablename === "HttpQuotaPolicy") {
        await owner.$executeRawUnsafe(`REVOKE ALL ON TABLE public."HttpQuotaPolicy" FROM ${role}`);
        await owner.$executeRawUnsafe(`GRANT SELECT ON TABLE public."HttpQuotaPolicy" TO ${role}`);
      } else if (tablename === "HttpAdmission") {
        await owner.$executeRawUnsafe(`REVOKE ALL ON TABLE public."HttpAdmission" FROM ${role}`);
        await owner.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE ("releasedAt", "releaseReason") ON TABLE public."HttpAdmission" TO ${role}`);
      } else if (tablename === "Credential") {
        // Ciphertext rotation and key rewrap only; identity, tenant and type are immutable.
        await owner.$executeRawUnsafe(`REVOKE ALL ON TABLE public."Credential" FROM ${role}`);
        await owner.$executeRawUnsafe(`GRANT SELECT, INSERT, DELETE, UPDATE ("keyVersion", "wrappedKey", "ciphertext", "updatedAt", "rotatedAt") ON TABLE public."Credential" TO ${role}`);
      } else if (tablename === "ManualExecutionReceipt") {
        await owner.$executeRawUnsafe(`REVOKE ALL ON TABLE public."ManualExecutionReceipt" FROM ${role}`);
        await owner.$executeRawUnsafe(`GRANT SELECT, INSERT ON TABLE public."ManualExecutionReceipt" TO ${role}`);
      } else {
        await owner.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.${identifier(tablename)} TO ${role}`);
      }
    }
    await owner.$executeRawUnsafe(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${role}`);
    const connected = await runtime.$queryRaw<{ name: string; role: string }[]>`
      SELECT current_database() AS name, current_user AS role
    `;
    if (connected[0]?.name !== TEST_DB_NAME || connected[0]?.role !== username) {
      throw new Error("Unexpected runtime database connection.");
    }
  } catch {
    throw new Error("CI runtime role provisioning or login verification failed. Check the separate test service credentials and grants.");
  } finally {
    await Promise.all([owner.$disconnect(), runtime.$disconnect()]);
  }
}
