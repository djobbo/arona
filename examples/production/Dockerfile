# Build from the repository root so the pnpm workspace is available:
#   docker build -f examples/production/Dockerfile -t arona-bot .
FROM node:24-alpine AS build

RUN corepack enable
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json vite.config.ts ./
COPY patches ./patches
COPY packages ./packages
COPY examples ./examples
COPY docs ./docs

RUN pnpm install --frozen-lockfile
RUN pnpm exec vpr --filter '@arona/*' build
RUN pnpm --filter @arona-ex/production build

FROM node:24-alpine AS runtime

RUN corepack enable
WORKDIR /app
COPY --from=build /app /app
WORKDIR /app/examples/production
ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "dist/index.js"]
