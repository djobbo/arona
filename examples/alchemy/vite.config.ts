import path from "node:path";
import { defineConfig } from "vite-plus";

const root = path.resolve(__dirname, "../..");

export default defineConfig({
  resolve: {
    alias: {
      "@arona/discord/worker": path.resolve(root, "packages/discord/src/worker.ts"),
      "@arona/discord/testing": path.resolve(root, "packages/discord/src/testing.ts"),
      "@arona/discord": path.resolve(root, "packages/discord/src/index.ts"),
      "@arona/cloudflare": path.resolve(root, "packages/cloudflare/src/index.ts"),
      "@arona/alchemy": path.resolve(root, "packages/alchemy/src/index.ts"),
      "@arona/core/node": path.resolve(root, "packages/core/src/session-node.ts"),
      "@arona/core": path.resolve(root, "packages/core/src/index.ts"),
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
