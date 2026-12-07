import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: {
      index: "src/index.ts",
      types: "src/types.ts",
      "web-api": "src/web-api.ts",
      "socket-mode": "src/socket-mode.ts",
      http: "src/http.ts",
      transport: "src/transport.ts",
      testing: "src/testing.ts",
    },
    outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
    format: ["esm"],
    dts: true,
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
