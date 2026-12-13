# @arona/plugin-vite

The Vite plugin for Arona bots. It builds a bot as a Node SSR bundle and, in
watch mode, restarts the built bot on every rebuild.

## Why

A bot entry is a Node program, not a browser bundle. The plugin keeps the SSR
build config, the `dotenv` load, the bot supervisor, and the render budget check
in one place so `vite.config.ts` is the only file that describes a bot.

```ts
// vite.config.ts
import Arona from "@arona/plugin-vite";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [Arona.plugin({ entry: "./src/index.ts" })],
});
```

```bash
# watch, rebuild, and restart the bot
vp build --watch --mode development

# build a bot for production into dist/index.js
vp build
```

Import the plugin directly from `@arona/plugin-vite`:

`Arona.plugin` accepts `entry`, `outDir`, `argv`, `env`, and `budgetPreviews`.
Set `budgetPreviews` to a module that exports serialized Discord or Slack
messages to fail a production build before a provider rejects one.
