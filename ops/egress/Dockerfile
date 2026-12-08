# FlowForge egress executor: the only FlowForge process with an outbound route.
# It holds no database or queue configuration and refuses to start if any
# control-plane secret (DATABASE_URL, REDIS_URL, vault keys, AUTH_SECRET) is set.
# Build from the repository root:
#   docker build -f ops/egress/Dockerfile -t flowforge-egress .

FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS build
RUN npm install --global pnpm@9.15.0
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/validation/package.json packages/validation/
COPY packages/db/package.json packages/db/
COPY apps/worker/package.json apps/worker/
# Scripts are skipped: the executor never loads Prisma, so no client is generated.
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "@flowforge/worker..."
COPY packages/validation packages/validation
COPY apps/worker/tsconfig.json apps/worker/
COPY apps/worker/src apps/worker/src
RUN pnpm --filter @flowforge/validation build

FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694
ENV NODE_ENV=production EGRESS_HOST=0.0.0.0 EGRESS_PORT=8790 LOG_SERVICE_NAME=@flowforge/egress
WORKDIR /repo
# Root-owned, read-only for the runtime user.
COPY --from=build /repo /repo
USER node
EXPOSE 8790
HEALTHCHECK --interval=10s --timeout=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8790/healthz >/dev/null || exit 1
WORKDIR /repo/apps/worker
CMD ["node", "--import", "tsx", "src/egress/main.ts"]
