import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    // Integration tests talk to Redis (Docker) and can be slower than unit tests
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
