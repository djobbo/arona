# @arona/devtools

Development transport and control host for Arona.

## Run a bot with DevTools

Add the DevTools plugin beside the Arona plugin, then run the usual watch
build. It starts the server, sets `ARONA_DEVTOOLS_URL` for the bot, and stops
the server with the watcher:

```ts
import Arona from "@arona/core/vite";
import { DevToolsVite } from "@arona/devtools/node";
import { defineConfig } from "vite-plus";

export default defineConfig({
  plugins: [Arona.plugin({ entry: "./src/index.ts" }), DevToolsVite.plugin({ dispatch: true })],
});
```

```sh
vp build --watch --mode development
```

`DevToolsVite.plugin` mirrors `DevToolsVite.plugin` from
`@effect/ui-devtools/node`: it accepts the `DevToolsServer` options (`port`,
`size`, `keep`, `dispatch`, `fields`), keeps the server in a scoped fiber, and
warns instead of failing when the port is taken.

The bot entry must provide the layer:

```ts
import { layerFromEnv } from "@arona/devtools";
import { Effect, Layer } from "effect";

program.pipe(Effect.provide(Layer.merge(appLayer, layerFromEnv())));
```

`layerFromEnv` is `Layer.empty` unless `NODE_ENV=development` and
`ARONA_DEVTOOLS_URL` is set. `Controllables` has a disabled default, so a
production bot registers no DevTools roots.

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

Dispatch runs the app's real `update` and Commands, so it is enabled only by
`arona-devtools serve` and `DevToolsVite.plugin` (which start the server
with dispatch on), and the
server listens on loopback only.

## Server only

```sh
arona-devtools serve --port 4774
```

The server serves the web inspector and MCP endpoint once the local
`@effect/ui-devtools` viewer is built.
