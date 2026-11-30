import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: {
      index: "src/index.ts",
      testing: "src/testing/index.ts",
      worker: "src/worker/index.ts",
      gateway: "src/gateway/index.ts",
    },
    outExtensions: ({ format }) => ({
      js: format === "es" ? ".js" : ".cjs",
      dts: format === "es" ? ".d.ts" : ".d.cts",
    }),
    format: ["esm", "cjs"],
    dts: true,
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
