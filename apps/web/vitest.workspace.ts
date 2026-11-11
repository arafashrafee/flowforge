import { fileURLToPath } from "node:url";
import { defineWorkspace } from "vitest/config";

// Vitest 2 model: a workspace file lists complete projects. The web app runs
// two: jsdom unit tests for React islands/pure logic (default behavior of the
// existing suites) and a Node-environment integration project for the HTTP
// auth suite (spawns the dev server via globalSetup).
const srcDir = fileURLToPath(new URL("./src", import.meta.url));

const DEFAULT_EXCLUDE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/cypress/**",
  "**/.{idea,git,cache,output,temp}/**",
  "**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*",
];

export default defineWorkspace([
  {
    resolve: {
      alias: {
        "@": srcDir,
      },
    },
    test: {
      name: "unit",
      environment: "jsdom",
      globals: true,
      setupFiles: ["./test/setup.ts"],
      include: ["test/**/*.test.{ts,tsx}"],
      exclude: [...DEFAULT_EXCLUDE, "test/**/*.integration.test.ts"],
      testTimeout: 10_000,
    },
  },
  {
    resolve: {
      alias: {
        "@": srcDir,
      },
    },
    test: {
      name: "integration",
      environment: "node",
      globals: true,
      include: ["test/**/*.integration.test.ts"],
      globalSetup: ["./test/integration/global-setup.ts"],
      pool: "forks",
      poolOptions: { forks: { singleFork: true } },
      testTimeout: 60_000,
      hookTimeout: 300_000,
    },
  },
]);
