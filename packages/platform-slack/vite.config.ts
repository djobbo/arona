import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: {
      index: "src/index.ts",
      testing: "src/testing/index.ts",
      transport: "src/transport/index.ts",
      "transport-types": "src/transport/types.ts",
      "transport-web-api": "src/transport/web-api.ts",
      "transport-socket-mode": "src/transport/socket-mode.ts",
      "transport-http": "src/transport/http.ts",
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
