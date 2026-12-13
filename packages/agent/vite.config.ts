import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: {
      index: "src/index.ts",
      discord: "src/discord.ts",
      slack: "src/slack.ts",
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
