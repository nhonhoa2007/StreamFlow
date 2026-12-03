# Build the browser API origin into Next.js; server requests use the runtime URL.
FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.33.2 --activate
WORKDIR /app

FROM base AS builder
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json tsconfig.base.json ./
COPY shared ./shared
COPY backend ./backend
COPY frontend ./frontend
RUN pnpm install --frozen-lockfile

ARG NEXT_PUBLIC_API_BASE_URL=https://127.0.0.1:18443
ENV NEXT_PUBLIC_API_BASE_URL=$NEXT_PUBLIC_API_BASE_URL
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @streamflow/contracts build && \
    pnpm --filter @streamflow/database build && \
    pnpm --filter @streamflow/web build

FROM base AS runner
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs
COPY --chown=nextjs:nodejs --from=builder /app ./
USER nextjs
EXPOSE 3001
CMD ["pnpm", "--filter", "@streamflow/web", "start", "--hostname", "0.0.0.0"]
