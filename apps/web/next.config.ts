import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  /**
   * The integration suite runs a SECOND dev server next to a human's
   * interactive one. Next.js takes a per-distDir dev lock (`<distDir>/lock`
   * plus logs and the build cache), so the harness points its server at
   * `.next-test` via env var — this only ever deviates from the default when
   * the test bootstrap sets it; normal dev/build are untouched.
   */
  distDir: process.env.NEXT_TEST_DIST_DIR ?? ".next",
  // Native/Node-only packages stay outside the bundler: Prisma's engine,
  // argon2's .node binding and ioredis must load as runtime imports.
  serverExternalPackages: ["@prisma/client", "@node-rs/argon2", "ioredis", "nodemailer"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
