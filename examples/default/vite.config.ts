import Arona from "@arona/plugin-vite";
import { DevToolsVite } from "@arona/devtools/node";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [Arona.plugin({ entry: "./src/index.ts" }), DevToolsVite.plugin({ dispatch: true })],
  test: {
    include: ["src/**/*.test.ts"],
  },
});
