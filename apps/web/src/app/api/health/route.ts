import { connection } from "next/server";

/**
 * Liveness probe: the process is up and serving. Touches no dependency, so a
 * database outage never makes the orchestrator restart healthy web
 * containers. Use /api/ready to decide whether to route traffic here.
 */
export async function GET(): Promise<Response> {
  await connection();
  return Response.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
}
