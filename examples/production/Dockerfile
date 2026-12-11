# Build from the repository root so the pnpm workspace is available:
#   docker build -f examples/production/Dockerfile -t arona-bot .
FROM node:26-alpine AS build

RUN corepack enable && corepack prepare pnpm@12.26.0 --activate
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json vite.config.ts ./
COPY patches ./patches
COPY packages ./packages
COPY examples ./examples
COPY docs ./docs

RUN pnpm install --frozen-lockfile
RUN pnpm exec vpr --filter '@arona/*' build
RUN pnpm --filter @arona-ex/production build

FROM node:26-alpine AS runtime

RUN corepack enable
WORKDIR /app
COPY --from=build /app /app
WORKDIR /app/examples/production
ENV NODE_ENV=production
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "dist/index.js"]
