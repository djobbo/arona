import Arona from "@arona/plugin-vite";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [Arona.plugin({ entry: "./src/index.ts" })],
  test: {
    include: ["src/**/*.test.ts"],
  },
});
