FROM node:22-alpine@sha256:0e1754758c2df4cfa3e68d59e2e1b7374bb7fd9ea6328eaaacf15cc934af8202
ENV NEXT_TELEMETRY_DISABLED=1
RUN apk add --no-cache openssl=3.5.9-r1
RUN npm install --global pnpm@9.15.0
WORKDIR /app
RUN chown node:node /app
COPY --chown=node:node . .
USER node
RUN pnpm install --frozen-lockfile && \
    pnpm --filter @flowforge/db exec prisma generate --schema prisma/schema.prisma && \
    pnpm build
