import path from "node:path";
import { defineConfig } from "vite-plus";

const root = path.resolve(__dirname, "../..");

export default defineConfig({
  resolve: {
    alias: {
      "@arona/adapter-discord/worker": path.resolve(
        root,
        "packages/adapter-discord/src/worker/index.ts",
      ),
      "@arona/adapter-discord/testing": path.resolve(
        root,
        "packages/adapter-discord/src/testing/index.ts",
      ),
      "@arona/adapter-discord": path.resolve(root, "packages/adapter-discord/src/index.ts"),
      "@arona/platform-discord/types": path.resolve(root, "packages/platform-discord/src/types.ts"),
      "@arona/platform-discord/gateway": path.resolve(
        root,
        "packages/platform-discord/src/gateway.ts",
      ),
      "@arona/platform-discord/rest": path.resolve(root, "packages/platform-discord/src/rest.ts"),
      "@arona/platform-discord/signature": path.resolve(
        root,
        "packages/platform-discord/src/signature.ts",
      ),
      "@arona/platform-discord/helpers": path.resolve(
        root,
        "packages/platform-discord/src/helpers.ts",
      ),
      "@arona/platform-discord": path.resolve(root, "packages/platform-discord/src/index.ts"),
      "@arona/store-cloudflare/migrations": path.resolve(
        root,
        "packages/store-cloudflare/src/migrations.ts",
      ),
      "@arona/store-cloudflare": path.resolve(root, "packages/store-cloudflare/src/index.ts"),
      "@arona/adapter-discord-alchemy": path.resolve(
        root,
        "packages/adapter-discord-alchemy/src/index.ts",
      ),
      "@arona/core/node": path.resolve(root, "packages/core/src/session/node.ts"),
      "@arona/core": path.resolve(root, "packages/core/src/index.ts"),
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
