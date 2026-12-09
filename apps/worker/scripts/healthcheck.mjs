// Container healthcheck for the worker (see src/health.ts). Exits 0 only when
// the heartbeat file was rewritten within the last 90 seconds, i.e. the worker
// is running and its last Redis heartbeat succeeded.
import { stat } from "node:fs/promises";

const STALE_MS = 90_000;
const file = process.env.WORKER_HEALTH_FILE;
if (!file) {
  console.error("WORKER_HEALTH_FILE is not set");
  process.exit(1);
}
try {
  const { mtimeMs } = await stat(file);
  const age = Date.now() - mtimeMs;
  if (age > STALE_MS) {
    console.error(`heartbeat is ${Math.round(age / 1000)}s old`);
    process.exit(1);
  }
} catch {
  console.error("no heartbeat yet");
  process.exit(1);
}
