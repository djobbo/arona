import path from "node:path";
import { defineConfig } from "vite-plus";

const root = path.resolve(__dirname, "../..");

export default defineConfig({
  resolve: {
    alias: {
      "@arona/platform-slack/testing": path.resolve(
        root,
        "packages/platform-slack/src/testing/index.ts",
      ),
      "@arona/platform-slack": path.resolve(root, "packages/platform-slack/src/index.ts"),
      "@arona/core": path.resolve(root, "packages/core/src/index.ts"),
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
