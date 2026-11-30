import path from "node:path";
import { defineConfig } from "vite-plus";

const root = path.resolve(__dirname, "../..");

export default defineConfig({
  resolve: {
    alias: {
      "@arona/platform-discord/testing": path.resolve(
        root,
        "packages/platform-discord/src/testing/index.ts",
      ),
      "@arona/platform-discord": path.resolve(root, "packages/platform-discord/src/index.ts"),
      "@arona/store-sqlite/migrations": path.resolve(
        root,
        "packages/store-sqlite/src/migrations.ts",
      ),
      "@arona/store-sqlite": path.resolve(root, "packages/store-sqlite/src/index.ts"),
      "@arona/core": path.resolve(root, "packages/core/src/index.ts"),
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
