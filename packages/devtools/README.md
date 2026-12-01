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
`ARONA_DEVTOOLS_URL` is set. `Controllables` has a disabled default, so a
production bot registers no DevTools roots.

## Terminal inspector

```sh
arona-devtools tui --server http://127.0.0.1:4774
```

The terminal view follows the server's newest session.

| Key               | Does                                                               |
| ----------------- | ------------------------------------------------------------------ |
| `↑`/`↓`, `k`/`j`  | Move through the timeline                                          |
| `p`               | Pause and time travel at the selected entry; press again to follow |
| `d`               | Open the schema-driven dispatch editor                             |
| `Ctrl+N`/`Ctrl+P` | Cycle the message schema's examples while editing                  |
| `Enter`           | Send the draft                                                     |
| `Esc`             | Cancel the draft                                                   |
| `f`               | Cycle the filter                                                   |
| `c`               | Clear the session buffer                                           |
| `g`               | Follow live entries                                                |
| `q`               | Quit                                                               |

Pause and time travel send `Show`/`Resume` to the app's control host through
the DevTools server's `/rpc` route. When a mount passes an application `layer`
that needs services, also pass a self-contained `paintLayer`; paint runs
outside the mount and cannot supply application requirements. The host builds the recorded state at that
entry, including query results from `QueryChanged`, and asks the platform
target to paint it; Discord and Slack both edit the real message. Controls in
the painted copy render disabled, so a preview button cannot route to the live
root. While paused, live snapshots are held and platform interactions are
dropped, so the shown message cannot move under you. `Resume` repaints the live
tree even when no live edit arrived while paused. The TUI still shows the
entry's Model and diff for reading.

Pressing `d` fetches the selected instance's message schema, lists a decodable
example for every `_tag`, and starts the draft from the first usable one.
`Ctrl+N`/`Ctrl+P` cycle the examples; edit the JSON before sending. Dispatch
decodes the draft with the instance's Schema and runs the real update and
Commands.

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
