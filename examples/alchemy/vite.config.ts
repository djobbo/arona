import path from "node:path";
import { defineConfig } from "vite-plus";

const root = path.resolve(__dirname, "../..");

export default defineConfig({
  resolve: {
    alias: {
      "@arona/platform-discord/worker": path.resolve(
        root,
        "packages/platform-discord/src/worker/index.ts",
      ),
      "@arona/platform-discord/testing": path.resolve(
        root,
        "packages/platform-discord/src/testing/index.ts",
      ),
      "@arona/platform-discord": path.resolve(root, "packages/platform-discord/src/index.ts"),
      "@arona/store-cloudflare/migrations": path.resolve(
        root,
        "packages/store-cloudflare/src/migrations.ts",
      ),
      "@arona/store-cloudflare": path.resolve(root, "packages/store-cloudflare/src/index.ts"),
      "@arona/platform-discord-alchemy": path.resolve(
        root,
        "packages/platform-discord-alchemy/src/index.ts",
      ),
      "@arona/core/node": path.resolve(root, "packages/core/src/session/node.ts"),
      "@arona/core": path.resolve(root, "packages/core/src/index.ts"),
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
