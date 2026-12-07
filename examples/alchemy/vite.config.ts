import { defineConfig } from "vite-plus";

const root = new URL("../..", import.meta.url);
const at = (file: string) => new URL(file, root).pathname;

export default defineConfig({
  resolve: {
    alias: {
      "@arona/adapter-discord/worker": at("packages/adapter-discord/src/worker/index.ts"),
      "@arona/adapter-discord/testing": at("packages/adapter-discord/src/testing/index.ts"),
      "@arona/adapter-discord": at("packages/adapter-discord/src/index.ts"),
      "@arona/platform-discord/types": at("packages/platform-discord/src/types.ts"),
      "@arona/platform-discord/gateway": at("packages/platform-discord/src/gateway.ts"),
      "@arona/platform-discord/rest": at("packages/platform-discord/src/rest.ts"),
      "@arona/platform-discord/signature": at("packages/platform-discord/src/signature.ts"),
      "@arona/platform-discord/helpers": at("packages/platform-discord/src/helpers.ts"),
      "@arona/platform-discord": at("packages/platform-discord/src/index.ts"),
      "@arona/store-cloudflare/migrations": at("packages/store-cloudflare/src/migrations.ts"),
      "@arona/store-cloudflare": at("packages/store-cloudflare/src/index.ts"),
      "@arona/adapter-discord-alchemy": at("packages/adapter-discord-alchemy/src/index.ts"),
      "@arona/core/node": at("packages/core/src/session/node.ts"),
      "@arona/core": at("packages/core/src/index.ts"),
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
