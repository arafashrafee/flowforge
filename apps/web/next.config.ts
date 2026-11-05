import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // Native/Node-only packages stay outside the bundler: Prisma's engine,
  // argon2's .node binding and ioredis must load as runtime imports.
  serverExternalPackages: ["@prisma/client", "@node-rs/argon2", "ioredis"],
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
