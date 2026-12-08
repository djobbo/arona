import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: {
      index: "src/index.ts",
      testing: "src/testing/index.ts",
      worker: "src/worker/index.ts",
      gateway: "src/gateway/index.ts",
      transport: "src/transport/index.ts",
      "transport-types": "src/transport/types.ts",
      "transport-gateway": "src/transport/gateway.ts",
      "transport-rest": "src/transport/rest.ts",
      "transport-signature": "src/transport/signature.ts",
      "transport-helpers": "src/transport/helpers.ts",
    },
    outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
    format: ["esm"],
    dts: true,
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
