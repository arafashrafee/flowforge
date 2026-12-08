import { httpAllowedTargetsEnvironmentSchema } from "@flowforge/validation";
import { createLogger } from "../logger.js";
import { createSecureHttpTransport } from "../http/secure-request.js";
import { parseEgressSecret } from "./protocol.js";
import { createEgressServer } from "./server.js";

/**
 * Egress executor entrypoint. Deploy it alone in a network namespace that has
 * an outbound route but no route to PostgreSQL, Redis or the web app, and give
 * the worker no outbound route at all (see docker-compose.egress.yml).
 *
 * It refuses to start while holding control-plane secrets: a compromise of
 * this process must not yield database, queue or vault access.
 */
const FORBIDDEN_ENV = [
  "DATABASE_URL", "DATABASE_OWNER_URL", "REDIS_URL", "AUTH_SECRET",
  "CREDENTIAL_ENCRYPTION_KEY", "CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS",
] as const;

function list(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map((part) => part.trim()).filter(Boolean);
}

function main(): void {
  const logger = createLogger(process.env.LOG_LEVEL ?? "info");
  const present = FORBIDDEN_ENV.filter((name) => (process.env[name] ?? "") !== "");
  if (present.length > 0) {
    logger.fatal({ present }, "egress executor must not hold control-plane secrets");
    process.exit(1);
  }
  const secret = parseEgressSecret(process.env.EGRESS_SHARED_SECRET);
  const allowedTargets = httpAllowedTargetsEnvironmentSchema.parse(process.env.HTTP_EXECUTION_ALLOWED_TARGETS);
  if (allowedTargets.length === 0) {
    logger.fatal("HTTP_EXECUTION_ALLOWED_TARGETS is empty; refusing to start an executor that can reach nothing");
    process.exit(1);
  }
  const transport = createSecureHttpTransport({
    allowedTargets,
    blockedCidrs: list(process.env.HTTP_EXECUTION_BLOCKED_CIDRS),
    blockedHostnames: list(process.env.HTTP_EXECUTION_BLOCKED_HOSTNAMES),
  });
  const server = createEgressServer({
    secret,
    transport,
    onAttempt: (event) => logger.info(event, "egress attempt"),
  });
  const port = Number(process.env.EGRESS_PORT ?? 8790);
  const host = process.env.EGRESS_HOST ?? "127.0.0.1";
  server.listen(port, host, () => logger.info({ host, port, targets: allowedTargets.length }, "egress executor listening"));

  const stop = () => {
    logger.info("egress executor shutting down");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 12_000).unref();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

main();
