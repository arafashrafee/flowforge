import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Loads the repo-root `.env` / `.env.local` into `process.env` (first write
 * wins). Vitest's globalSetup and test files can run in different worker
 * processes, so every integration entry point imports this as a side effect —
 * before anything touches Prisma/Redis.
 */
const ROOT = fileURLToPath(new URL("../../../..", import.meta.url));

function loadEnvFile(path: string): void {
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch {
    return; // optional file
  }

  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Z0-9_]+$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(`${ROOT}/.env`);
loadEnvFile(`${ROOT}/.env.local`);
