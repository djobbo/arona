import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: {
      index: "src/index.ts",
      testing: "src/testing.ts",
      worker: "src/worker.ts",
      gateway: "src/gateway-entry.ts",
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
