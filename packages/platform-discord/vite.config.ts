import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: {
      index: "src/index.ts",
      types: "src/types.ts",
      gateway: "src/gateway.ts",
      rest: "src/rest.ts",
      signature: "src/signature.ts",
      helpers: "src/helpers.ts",
      transport: "src/transport.ts",
    },
    outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
    format: ["esm"],
    dts: true,
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
