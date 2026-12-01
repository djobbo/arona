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

The terminal view follows the server's newest session: timeline, filters, entry
detail, clear, follow, and quit. It is read-only. It needs Node 26.4+ with
`--experimental-ffi`, or Bun 1.3.14+.

## Server only

```sh
arona-devtools serve --port 4774
```

The server also serves the web inspector and MCP endpoint once the local
`@effect/ui-devtools` viewer is built.
