# @arona/playground

A no-token browser playground for Arona components.

Write an Effect UI component once, open a page, and see the real Discord
Components V2 and Slack Block Kit renders side by side. Click the controls,
watch the state change, edit props, then share a URL that replays the whole
interaction log. No bot, no gateway connection, no tokens.

Under the hood the playground is a small Vite server. It loads your entry module
through Vite SSR and mounts each component against the platform testing fakes
(`FakeChannel` and `FakeSlackClient`), so the render, the interaction payload and
the update all run through the same Arona lifecycle a production bot uses.

## Why

Platform UI is hard to iterate on: every change means a bot restart, a message
edit, and a real click. The playground removes that loop. It is also a debugging
tool: the payload and the renderer state are always one click away, so you can
see exactly what Discord or Slack would receive and what your model became.

## Five-minute demo

1. Add the package and a Vite runner to your project (this monorepo uses
   `vp`):

   ```sh
   vp add -D @arona/playground
   ```

2. Create `playground.ts` beside your bot code:

   ```ts
   import { definePlayground, scene } from "@arona/playground";
   import { DiscordCounter } from "./components/counter.discord";
   import { SlackCounter } from "./components/counter.slack";

   export default definePlayground({
     title: "Counter",
     scenarios: [
       scene("counter", {
         title: "Counter",
         description: "One model, two platforms.",
         discord: { component: DiscordCounter, props: { step: 1 } },
         slack: { component: SlackCounter, props: { step: 1 } },
       }),
     ],
   });
   ```

3. Start the playground:

   ```sh
   arona-playground --port 5173
   ```

   Or call it from a script:

   ```ts
   import { createPlayground, close, interact, render } from "@arona/playground";
   import { Effect } from "effect";

   const program = Effect.gen(function* () {
     const playground = yield* createPlayground({ entry: "playground.ts" });
     yield* Effect.logInfo(`Open ${playground.url}`);

     // The same engine the browser talks to:
     const rendered = yield* render(playground, { scenario: "counter" });
     const next = yield* interact(playground, {
       scenario: "counter",
       platform: "discord",
       index: 0,
     });
     yield* Effect.logInfo(`Clicked ${next.entry.label}; log has ${next.log.length}`);

     yield* close(playground);
     return rendered;
   });
   ```

4. In the browser: pick a scenario, click `+1` in either panel, open the
   **State** tab to see `{"count": 1}`, the **Payload** tab to see the exact
   wire JSON, and **Share** to copy a URL. Opening that URL re-mounts the
   scenario and replays every recorded step.

## What the UI gives you

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ◈ Arona playground        no token  fake transports   [Replay log] [Share]  │
├────────────┬────────────────────────────────────────────┬────────────────────┤
│ Scenarios  │  ┌──────────────────┐ ┌──────────────────┐  │ TREE STATE PAYLOAD │
│  Counter   │  │ DISCORD          │ │ SLACK            │  │                    │
│  Discord   │  │ # playground     │ │ # playground     │  │ {                  │
│            │  │ A arona  APP     │ │ a arona  APP     │  │   "/Counter": {    │
│ Props      │  │ ┌──────────────┐ │ │ Count: 1         │  │     "count": 1     │
│  discord   │  │ │ Count: 1     │ │ │ ┌────────────┐   │  │   }                │
│  slack     │  │ │ ┌──────────┐ │ │ │ │   +1       │   │  │ }                  │
│            │  │ │ │   +1     │ │ │ │ └────────────┘   │  │                    │
│ [Apply]    │  │ │ └──────────┘ │ │ │                  │  │ [1] discord [0] +1 │
│            │  │ └──────────────┘ │ │                  │  │     12:04:05       │
│            │  │ controls [0] +1  │ │ controls [0] +1  │  │                    │
│            │  └──────────────────┘ └──────────────────┘  │ LOG                │
└────────────┴────────────────────────────────────────────┴────────────────────┘
```

- **Scenarios** switch between entries from your module.
- **Platforms** “both / discord / slack” hides a panel without changing state.
- **Props** edits JSON, validates it against the component's own props schema,
  and remounts the scenario.
- **Interactions** dispatch the same payload the platform sends; Discord buttons
  use `fakeButtonInteraction(custom_id)` and Slack buttons use
  `fakeAction(action_id)`.
- **Tree** shows the mounted component paths from `Renderer.State`.
- **State** is `Renderer.State`, keyed by component path.
- **Payload** is the exact wire JSON (`MessageSnapshot.components` for Discord,
  Block Kit blocks for Slack).
- **Share** encodes `{ scenario, props, steps }` in the URL fragment.

Selects and modals render in the payload but are not dispatchable from the
playground yet; buttons are.

## Programmatic API

```ts
import {
  close,
  createPlayground,
  interact,
  render,
  replay,
  state,
  type Playground,
} from "@arona/playground";
import { Effect } from "effect";

const program: Effect.Effect<void, import("@arona/playground").PlaygroundError> = Effect.gen(
  function* () {
    const playground = yield* createPlayground({ entry: "playground.ts", port: 0 });
    const first = yield* render(playground, { scenario: "counter" });
    const current = yield* state(playground, { scenario: "counter", platform: "slack" });
    const next = yield* interact(playground, {
      scenario: "counter",
      platform: "discord",
      index: 0,
    });
    const shared = yield* replay(playground, {
      scenario: "counter",
      steps: next.log.map(({ platform, index, label }) => ({ platform, index, label })),
    });
    yield* close(playground);
    return { first, current, shared };
  },
);
```

- `createPlayground(options)` starts Vite and loads the entry. Options:
  `root`, `entry`, `port` (0 for an OS-assigned port), `host`, `plugins`,
  `alias`.
- `render(playground, { scenario, props? })` mounts both platforms against the
  fakes and returns payloads, controls, state and log. `props` is keyed by
  platform and validated with the component's props schema.
- `interact(playground, { scenario, platform, index })` dispatches the control at
  `index` in the current control list and returns the new render plus the log
  entry.
- `state(playground, { scenario, platform? })` reads models without
  re-rendering.
- `replay(playground, { scenario, props?, steps })` re-mounts from scratch and
  applies each step. Steps carry `label` so a changed control fails with a
  clear error instead of silently clicking something else.
- `close(playground)` stops Vite and releases every mounted root. It is
  idempotent.

The engine is also available as a service (`Engine.layer(definition)`) for
tests and custom transports.

## Entry module

```ts
import { definePlayground, scene } from "@arona/playground";

export default definePlayground({
  title: "Optional page title",
  scenarios: [
    scene("id", {
      title: "Shown in the sidebar",
      description: "Optional subtitle",
      discord: { component: DiscordComponent, props: {/* typed by the component */}, layer },
      slack: { component: SlackComponent, props: {} },
    }),
  ],
});
```

Each platform entry accepts a self-contained `layer` for services the component
uses. The playground merges it into the mount exactly like
`mountMessage(..., { layer })`.

`scene` checks props against the component's props type at compile time, and the
server validates them with `component.definition.props` at runtime (including
edited JSON from the browser).

## HTTP API

The Vite server exposes the same operations as JSON:

| Method | Path            | Body / query                             |
| ------ | --------------- | ---------------------------------------- |
| GET    | `/api/info`     | —                                        |
| POST   | `/api/render`   | `{ scenario, props? }`                   |
| POST   | `/api/interact` | `{ scenario, platform, index }`          |
| POST   | `/api/replay`   | `{ scenario, props?, steps }`            |
| GET    | `/api/state`    | `?scenario=<id>&platform=discord\|slack` |

Errors use `{ error: { code, message, repair? } }` with stable
`playground/*` codes.

## Composing with `arona dev` / `arona preview`

The playground owns its Vite server because its UI root is the package's `ui`
directory, not your app's. Compose it at the CLI level:

- `arona dev` (or any watcher) can call `createPlayground` in a fiber beside the
  bot, or spawn `arona-playground`. The playground does not need the bot
  process; it loads your component module directly through Vite SSR.
- `arona preview` serves a built app. The playground has no separate build step
  — Vite compiles the UI on demand — so preview can either skip it or serve the
  same Effect handle from `createPlayground`.
- If a CLI only exposes a Vite plugin list, add `arona-playground` as a
  separate process; the package intentionally does not inject a second UI root
  into your app's Vite config.

`createPlayground` returns an Effect with no service requirements, so a CLI
built on `effect/cli` can compose it directly and keep it open with
`Effect.never` plus `Effect.ensuring(close(playground))`.

## Development

```sh
vp test      # engine, API routes and a real Vite SSR integration test
vpr --filter @arona/playground build
```

Tests define fixtures in `test/fixtures/components.ts`. The integration test
starts a real Vite server on an OS-assigned port, loads the fixture through SSR,
and exercises the API and the UI HTML.

## Known gaps

- Only button controls are dispatchable. Selects and modals appear in the
  payload and control list but need platform-specific fake payloads.
- The entry module is loaded once per server start. Editing it restarts the
  engine when the module is loaded again, but there is no hot reload of the
  definition; restart the CLI after changing the entry or its components.
- Props must be JSON-serializable to edit them in the browser.
- Screenshots of the real platform are not generated. The panels render the
  wire JSON with a small, faithful HTML decoder rather than Discord's or
  Slack's own renderer.
- No authentication: the server binds loopback and is a local development tool.
