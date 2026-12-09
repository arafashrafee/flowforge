# syntax=docker/dockerfile:1
# FlowForge production images. Build from the repository root:
#
#   docker build -f ops/deploy/Dockerfile --target web     -t flowforge-web .
#   docker build -f ops/deploy/Dockerfile --target worker  -t flowforge-worker .
#   docker build -f ops/deploy/Dockerfile --target migrate -t flowforge-migrate .
#
# web and worker share one runtime tree: a production-only dependency install
# plus the build outputs, root-owned and run as the unprivileged `node` user.
# migrate keeps the Prisma CLI, a development dependency, and only runs to
# apply migrations.

FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS base
ENV NEXT_TELEMETRY_DISABLED=1
# Prisma's query engine links against OpenSSL.
RUN apk add --no-cache openssl
WORKDIR /repo

FROM base AS manifests
RUN npm install --global pnpm@9.15.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json turbo.json ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/db/package.json packages/db/
COPY packages/validation/package.json packages/validation/

FROM manifests AS build
RUN --mount=type=cache,id=flowforge-pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
COPY packages packages
COPY apps apps
RUN pnpm --filter @flowforge/db exec prisma generate --schema prisma/schema.prisma \
 && pnpm --filter @flowforge/validation build \
 && pnpm --filter web build \
 && rm -rf apps/web/.next/cache

# Applies migrations and runtime-role grants, then exits.
FROM build AS migrate
COPY ops/deploy/grants.sql ops/deploy/grants.sql
USER node
WORKDIR /repo/packages/db
CMD ["sh", "-c", "pnpm exec prisma migrate deploy --schema prisma/schema.prisma && pnpm exec prisma db execute --schema prisma/schema.prisma --file /repo/ops/deploy/grants.sql"]

# Production dependencies only. Scripts are skipped: the Prisma client is
# generated in the build stage and copied in below.
FROM manifests AS prod-deps
RUN --mount=type=cache,id=flowforge-pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --prod --ignore-scripts

FROM base AS runtime
ENV NODE_ENV=production
# Everything is root-owned and read-only for the runtime user.
COPY --from=prod-deps /repo /repo
# The lockfile fixes this store path in both installs.
COPY --from=build /repo/node_modules/.pnpm/@prisma+client@5.22.0_prisma@5.22.0/node_modules/.prisma \
     /repo/node_modules/.pnpm/@prisma+client@5.22.0_prisma@5.22.0/node_modules/.prisma
COPY --from=build /repo/packages/db/index.ts /repo/packages/db/credential-envelope.ts /repo/packages/db/
COPY --from=build /repo/packages/validation/dist /repo/packages/validation/dist
COPY --from=build /repo/apps/worker/tsconfig.json /repo/apps/worker/
COPY --from=build /repo/apps/worker/src /repo/apps/worker/src
COPY --from=build /repo/apps/worker/scripts /repo/apps/worker/scripts
COPY --from=build /repo/apps/web/server.mjs /repo/apps/web/next.config.ts /repo/apps/web/
COPY --from=build /repo/apps/web/src/lib/server/client-ip.mjs /repo/apps/web/src/lib/server/
COPY --from=build /repo/apps/web/public /repo/apps/web/public
COPY --from=build /repo/apps/web/.next /repo/apps/web/.next
USER node

FROM runtime AS worker
WORKDIR /repo/apps/worker
ENV WORKER_HEALTH_FILE=/tmp/flowforge-worker-heartbeat
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "scripts/healthcheck.mjs"]
CMD ["node", "--import", "tsx", "src/index.ts"]

FROM runtime AS web
WORKDIR /repo/apps/web
ENV HOST=0.0.0.0 PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.mjs"]
