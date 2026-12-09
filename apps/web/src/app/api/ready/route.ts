import { connection } from "next/server";

import { checkReadiness } from "@/lib/server/readiness";

/** Readiness probe: 200 when PostgreSQL and Redis answer, otherwise 503. */
export async function GET(): Promise<Response> {
  await connection();
  const { ready, checks } = await checkReadiness();
  return Response.json(
    { status: ready ? "ready" : "unavailable", checks },
    { status: ready ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}
