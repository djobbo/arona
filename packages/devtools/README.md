# @arona/devtools

Development transport and control host for Arona.

## Run a bot with DevTools

Use the CLI:

```sh
arona dev
```

`arona dev` starts the DevTools server, the viewer, and the bot in watch mode,
and exports `ARONA_DEVTOOLS_URL` for the bot. It stops all three on Ctrl-C.
`arona doctor` reports whether the bot can reach the server.

The bot entry must provide the layer:

```ts
import { layerFromEnv } from "@arona/devtools";
import { Effect, Layer } from "effect";

program.pipe(Effect.provide(Layer.merge(appLayer, layerFromEnv())));
```

`layerFromEnv` is `Layer.empty` unless `NODE_ENV=development` and
`ARONA_DEVTOOLS_URL` is set. `Controllables` has a disabled default, so a
production bot registers no DevTools roots.

## Vite plugin

`DevToolsVite.plugin` exists for projects that run `vp build --watch` directly
instead of `arona dev`. It starts the server, sets `ARONA_DEVTOOLS_URL` for the
bot, and stops the server with the watcher. When `ARONA_DEVTOOLS_URL` is
already set (the CLI is supervising the server), it stays out of the way.

```ts
import Arona from "@arona/plugin-vite";
import { DevToolsVite } from "@arona/devtools/node";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [Arona.plugin({ entry: "./src/index.ts" }), DevToolsVite.plugin({ dispatch: true })],
});
```

It accepts the `DevToolsServer` options (`port`, `size`, `keep`, `dispatch`,
`fields`), keeps the server in a scoped fiber, and warns instead of failing
when the port is taken.

## Time travel and dispatch

Pause and time travel send `Show`/`Resume` to the app's control host through
the DevTools server's `/rpc` route. When a mount passes an application `layer`
that needs services, also pass a self-contained `paintLayer`; paint runs
outside the mount and cannot supply application requirements.

The host builds the recorded state at that entry, including query results from
`QueryChanged`, and asks the platform target to paint it; Discord and Slack
both edit the real message. Controls in the painted copy render disabled, so a
preview button cannot route to the live root. While paused, live snapshots are
held and platform interactions are dropped, so the shown message cannot move
under you. `Resume` repaints the live tree even when no live edit arrived while
paused.

Durable timers are part of the same control contract: a registered
`Controllable` exposes `timers()` with each pending timer's `id`, `kind`,
absolute `dueAt`, interval and `waiting`/`firing` state. The DevTools host can
read it alongside a root's model and instances.

Dispatch runs the app's real `update` and Commands, so it is enabled only when
the server starts with `dispatch: true` (`arona dev` does, and
`arona-devtools serve` starts it that way), and the server listens on loopback
only.

## Server only

`arona dev` supervises the server beside the bot. For a server without a bot
process, the original binary still works:

```sh
arona-devtools serve --port 4774
```

The server serves the web inspector and MCP endpoint once the local viewer is
built.
