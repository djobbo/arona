import { defineConfig } from "vite-plus";

const root = new URL("../..", import.meta.url);
const at = (file: string) => new URL(file, root).pathname;

export default defineConfig({
  resolve: {
    alias: {
      "@arona/discord/testing": at("packages/discord/src/testing/index.ts"),
      "@arona/discord": at("packages/discord/src/index.ts"),
      "@arona/transport-discord/types": at("packages/transport-discord/src/types.ts"),
      "@arona/transport-discord/gateway": at("packages/transport-discord/src/gateway.ts"),
      "@arona/transport-discord/rest": at("packages/transport-discord/src/rest.ts"),
      "@arona/transport-discord/signature": at("packages/transport-discord/src/signature.ts"),
      "@arona/transport-discord/helpers": at("packages/transport-discord/src/helpers.ts"),
      "@arona/transport-discord": at("packages/transport-discord/src/index.ts"),
      "@arona/core": at("packages/core/src/index.ts"),
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
