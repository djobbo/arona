import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: {
      index: "src/index.ts",
      card: "src/card/index.ts",
      testing: "src/testing/index.ts",
      transport: "src/transport/index.ts",
      "transport-testing": "src/transport/testing.ts",
    },
    outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
    format: ["esm"],
    dts: true,
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
