import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: {
      index: "src/index.ts",
      testing: "src/testing/index.ts",
      worker: "src/worker/index.ts",
      gateway: "src/gateway/index.ts",
    },
    outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
    format: ["esm"],
    dts: true,
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
