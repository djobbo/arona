import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: {
      index: "src/index.ts",
      migrations: "src/migrations.ts",
    },
    outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
    format: ["esm"],
    dts: true,
  },
  test: {
    include: ["src/**/*.test.ts"],
    // The differential memory/D1/KV property test runs 120 generated
    // sequences and takes ~4.5s alone. Under the parallel workspace suite it
    // can exceed the 5s default without any assertion failing; 20s keeps the
    // harness honest about real failures instead of CPU contention.
    testTimeout: 20_000,
  },
});
