import { defineConfig } from "vite-plus";

const root = new URL("../..", import.meta.url);
const at = (file: string) => new URL(file, root).pathname;

export default defineConfig({
  resolve: {
    alias: {
      "@arona/platform-discord/transport/types": at(
        "packages/platform-discord/src/transport/types.ts",
      ),
      "@arona/platform-discord/transport/gateway": at(
        "packages/platform-discord/src/transport/gateway.ts",
      ),
      "@arona/platform-discord/transport/rest": at(
        "packages/platform-discord/src/transport/rest.ts",
      ),
      "@arona/platform-discord/transport/signature": at(
        "packages/platform-discord/src/transport/signature.ts",
      ),
      "@arona/platform-discord/transport/helpers": at(
        "packages/platform-discord/src/transport/helpers.ts",
      ),
      "@arona/platform-discord/transport": at("packages/platform-discord/src/transport/index.ts"),
      "@arona/platform-discord/worker": at("packages/platform-discord/src/worker/index.ts"),
      "@arona/platform-discord/testing": at("packages/platform-discord/src/testing/index.ts"),
      "@arona/platform-discord": at("packages/platform-discord/src/index.ts"),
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
