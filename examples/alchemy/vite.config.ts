import { defineConfig } from "vite-plus";

const root = new URL("../..", import.meta.url);
const at = (file: string) => new URL(file, root).pathname;

export default defineConfig({
  resolve: {
    alias: {
      "@arona/platform-discord/worker": at("packages/platform-discord/src/worker/index.ts"),
      "@arona/platform-discord/testing": at("packages/platform-discord/src/testing/index.ts"),
      "@arona/platform-discord": at("packages/platform-discord/src/index.ts"),
      "@arona/transport-discord/types": at("packages/transport-discord/src/types.ts"),
      "@arona/transport-discord/gateway": at("packages/transport-discord/src/gateway.ts"),
      "@arona/transport-discord/rest": at("packages/transport-discord/src/rest.ts"),
      "@arona/transport-discord/signature": at("packages/transport-discord/src/signature.ts"),
      "@arona/transport-discord/helpers": at("packages/transport-discord/src/helpers.ts"),
      "@arona/transport-discord": at("packages/transport-discord/src/index.ts"),
      "@arona/store-cloudflare/migrations": at("packages/store-cloudflare/src/migrations.ts"),
      "@arona/store-cloudflare": at("packages/store-cloudflare/src/index.ts"),
      "@arona/deploy-cloudflare": at("packages/deploy-cloudflare/src/index.ts"),
      "@arona/core/node": at("packages/core/src/session/node.ts"),
      "@arona/core": at("packages/core/src/index.ts"),
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
