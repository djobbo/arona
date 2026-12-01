# @arona/devtools

Development transport and terminal inspector for Arona.

## Run a bot with DevTools

```sh
arona-devtools dev ./src/index.ts
```

This starts the DevTools server, sets `ARONA_DEVTOOLS_URL` for the bot, and
runs `arona dev`. The bot entry must provide the layer:

```ts
import { layerFromEnv } from "@arona/devtools";
import { Effect, Layer } from "effect";

program.pipe(Effect.provide(Layer.merge(appLayer, layerFromEnv())));
```

`layerFromEnv` is `Layer.empty` unless `NODE_ENV=development` and
`ARONA_DEVTOOLS_URL` is set.

## Terminal inspector

```sh
arona-devtools tui --server http://127.0.0.1:4774
```

The terminal view follows the server's newest session.

| Key              | Does                                                               |
| ---------------- | ------------------------------------------------------------------ |
| `↑`/`↓`, `k`/`j` | Move through the timeline                                          |
| `p`              | Pause and time travel at the selected entry; press again to follow |
| `d`              | Draft a dispatch from the selected update's message                |
| `Enter`          | Send the draft                                                     |
| `Esc`            | Cancel the draft                                                   |
| `f`              | Cycle the filter                                                   |
| `c`              | Clear the session buffer                                           |
| `g`              | Follow live entries                                                |
| `q`              | Quit                                                               |

Pause and time travel send `Show`/`Resume` to the app's control host through
the DevTools server's `/rpc` route. The host builds the state at that entry and
asks the platform target to paint it; on Discord this edits the real message.
While paused, live snapshots are held and platform interactions are dropped, so
the shown message cannot move under you. The TUI still shows the entry's Model
and diff for reading.

Dispatch sends a message to the app's control host, decodes it with the
instance's Schema, and runs the real update and Commands.

Dispatch runs the app's real `update` and Commands, so it is enabled only by
`arona-devtools dev`/`serve` (which start the server with dispatch on) and the
server listens on loopback only.

The terminal view needs Node 26.4+ with `--experimental-ffi`, or Bun 1.3.14+.

## Server only

```sh
arona-devtools serve --port 4774
```

The server also serves the web inspector and MCP endpoint once the local
`@effect/ui-devtools` viewer is built.
