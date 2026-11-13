import { db, Prisma } from "@flowforge/db";

// Execution columns are UTC TIMESTAMP(3), without a session time zone.
// Keep all eligibility checks and persisted deadlines on the PostgreSQL clock.
export const executionDatabaseTime = Prisma.sql`date_trunc('milliseconds', statement_timestamp() AT TIME ZONE 'UTC')`;

export async function readExecutionDatabaseTime(): Promise<Date> {
  const [row] = await db.$queryRaw<{ now: Date }[]>`SELECT ${executionDatabaseTime} AS now`;
  if (!row) throw new Error("DATABASE_TIME_UNAVAILABLE");
  return row.now;
}
