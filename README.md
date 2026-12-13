<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/src/assets/arona-logo-dark.svg">
    <img src="docs/src/assets/arona-logo-light.svg" width="148" alt="Arona">
  </picture>
</p>

<h1 align="center">Arona</h1>

<p align="center"><strong>Durable, interactive chat UI for Discord, Slack, and Teams, built on Effect.</strong></p>

<p align="center">
  <a href="https://pkg.pr.new/~/djobbo/arona"><img src="https://pkg.pr.new/badge/djobbo/arona" alt="pkg.pr.new"></a>
  <a href="https://github.com/djobbo/arona/actions/workflows/code-qa.yml"><img src="https://github.com/djobbo/arona/actions/workflows/code-qa.yml/badge.svg" alt="Code QA"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
</p>

Arona turns [`effect/ui`](https://ui.effect.website/) components into native
Discord, Slack, and Microsoft Teams messages. A component tree renders as
Discord Components V2, Slack Block Kit, or an Adaptive Card. Arona routes each
interaction back to the component, runs a pure update, keeps the model in a
durable session store, and edits the message in place.

Package names follow one rule: the app-facing package is `platform-<platform>`
(`@arona/platform-discord`, `@arona/platform-slack`); every supporting package
is `<capability>-<target>` (`store-sqlite`, `deploy-cloudflare`). The wire for a
platform is a subpath, `platform-<platform>/transport`.

Guides and the generated API reference live at <https://djobbo.github.io/arona/>.
The [Discord and Slack parity matrix](https://djobbo.github.io/arona/guides/platform-parity/)
lists every element each platform supports.

## Why Arona

- **One model, two platforms.** The same Model, Message, and pure update rules
  drive a Discord or Slack host, with a native view for each platform.
- **Typed boundaries.** Props, models, messages, command options, and session
  records decode with `Schema`.
- **Interaction routing.** Every interactive element gets a stable id. A click
  or submit returns to that element.
- **Durable messages.** Session stores resume a message after a restart and
  reject stale interactions.
- **Explicit lifecycles.** Session, lease, message target, message root, and
  gateway login lifecycles are XState 6 machines.
- **Operational edges.** OTLP telemetry, test fakes, and a local DevTools host
  ship with the packages.

## Quick start

Create a bot with the CLI. You need Node `^22.18.0`, `^24.11.0`, or
`>=26.0.0`, and a Discord application with the `bot` and
`applications.commands` scopes. The [Discord guide](https://djobbo.github.io/arona/getting-started/discord/)
shows how to create one.

```bash
npx @arona/cli create my-bot
cd my-bot
cp .env.example .env
```

Add the bot token and application id to `.env`, then start everything with one
command:

```bash
npx @arona/cli dev
```

`arona dev` starts the bot in watch mode, the DevTools server and viewer, and
the MCP endpoint, and stops them on Ctrl-C. The counter template logs in,
registers `/counter`, and edits the message when you press `+1`.

Run `npx @arona/cli doctor` when a token or permission looks wrong. It prints the
missing env var and the exact command that fixes it; `arona doctor --online`
validates the token and install scopes against Discord.

Existing `pnpm create arona-app` scripts keep working: that package now prints a
notice and delegates to `arona create`.

To work on Arona itself instead, clone the repository and run the counter
example from source:

```bash
git clone https://github.com/djobbo/arona.git
cd arona
vp install
vpr --filter "@arona/*" build
vpr --filter @arona-ex/counter dev
```

`vpr` is the [Vite+](https://viteplus.dev) task runner. If `vp` is not on your
PATH, [install the global CLI](https://viteplus.dev/guide/global-cli) first.
`vp install` installs the workspace with the pinned package manager.

### Use Arona in your own app

Arona is pre-release. Package changes publish preview builds to
[pkg.pr.new](https://pkg.pr.new/~/djobbo/arona). Install the `@arona/*` packages
from a build URL, or copy an example and rename its package.

Nightly builds use the `nightly` dist-tag:

```bash
vp add @arona/platform-discord@nightly
```

## The model

A component owns a Model. A Message describes what the view can send. `update`
is pure. The host serializes the view and paints the result.

```ts
import { UiSchema } from "effect/ui";
import * as Discord from "@arona/platform-discord";
import { ActionRow, Button, Container, Text } from "@arona/platform-discord";
import { Schema } from "effect";

const Clicked = UiSchema.TaggedEnum({ Clicked: {} });
const CounterProps = Schema.Struct({ start: Schema.optional(Schema.Int) });

const Counter = Discord.component({
  name: "Counter",
  props: CounterProps,
  model: Schema.Struct({ count: Schema.Finite }),
  message: Clicked,
}).make({
  init: ($) => ({ count: $.props.start ?? 0 }),
  update: {
    Clicked: ($) => $.evolve({ count: (count) => count + 1 }),
  },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `# Count: ${model.count}`),
        ActionRow(h, {
          children: [Button(h, { onClick: Clicked.Clicked(), children: ["+1"] })],
        }),
      ],
    }),
});
```

The full file also defines the slash command and the gateway client:
[`examples/counter/src/index.ts`](examples/counter/src/index.ts). The workspace
type-checks it.

### One interaction

```text
click
  │
  ▼
decode custom id
  │
  ▼
load session ──▶ acquire lease
  │
  ▼
pure update ──▶ CAS write (version)
  │
  ▼
render tree ──▶ edit message
```

The session write commits before the message is painted. A stale version
returns a conflict. The host repairs the message from stored state instead of
overwriting a newer version.

Both `@arona/platform-discord` and `@arona/platform-slack` provide an `AronaClient` service, and
both transport packages provide a swappable `Transport` layer. `client.mode` and the literal
`capabilities` record tell you what the chosen transport supports; gateway and
Socket Mode clients expose `messages` and `start`, while HTTP clients do not.
`@arona/core` exports `requireCapability`, which turns a missing feature into a
typed `TransportUnsupportedError`.

`Discord.bot(...)` declares a bot as pure data, `Discord.transport.gateway(...)`
or `.http(...)` chooses the wire, and `Discord.program(...)` runs the Node
gateway bot. `Discord.layer(...)` keeps the same composition available as a
layer, while `layerGateway` / `layerHttp` expose the concrete client class.

## Packages

**Runtime and platforms**

- `@arona/core`: renderer tree, message lifecycle, sessions, reliability,
  telemetry, and the Vite plugin.
- `@arona/testing`: cross-platform harness, record/replay, fake clock, and
  session-store fixtures.
- `@arona/platform-discord`: Components V2 vocabulary, commands, renderer,
  gateway/Worker clients, and the thin Effect-native dfx transport under
  `@arona/platform-discord/transport`.
- `@arona/platform-slack`: Block Kit vocabulary, renderer, Socket Mode/HTTP
  host, and the Effect-native Slack transport under
  `@arona/platform-slack/transport`.
- `@arona/platform-teams`: Adaptive Cards vocabulary,
  `adaptiveCard/action` invoke routing, and the Bot Framework transport.
- `@arona/platform-google-chat`: Cards v2 vocabulary and Chat API transport
  (preview).
- `@arona/platform-telegram`: text/Markdown, inline keyboards, callback routing,
  and the Bot API transport (preview).

**Product capabilities**

- `@arona/agent`: durable agent status, tool calls, approvals, artifacts, and
  citations for Discord and Slack.
- `@arona/workflow`: schema-first durable workflows with human steps, retries,
  compensation, and recovery.
- `@arona/kit`: pagination, confirm, poll, approval, wizard, settings, SLA, and
  triage patterns for Discord and Slack.
- `@arona/i18n`: typed dictionaries, locale resolution, plurals, Intl
  formatting, and platform-neutral markup.
- `@arona/tenancy`: multi-tenant identity, config, flags, components, secret
  references, and audit history.

**Stores**

- `@arona/store-sqlite`: durable Node session store.
- `@arona/store-postgres`: PostgreSQL session store with migrations, a scoped
  pool and health checks.
- `@arona/store-cloudflare`: D1 and KV session stores.
- `@arona/store-redis`: Redis session store with Lua CAS and leases.
- `@arona/store-dynamodb`: DynamoDB session store with conditional writes.
- `@arona/store-conformance`: the contract test kit every durable adapter runs.

**Production surfaces**

- `@arona/cloud`: projects, apps, environments, deployments, usage, and billing
  previews.
- `@arona/monetization`: plans, SKUs, grants, trials, entitlements, and
  Discord/Slack paywalls.
- `@arona/marketplace`: manifests, semver resolution, install plans, integrity,
  search, revenue, and a registry API.
- `@arona/enterprise`: RBAC, audit chain, redaction, residency, retention, and
  field-encryption ports.
- `@arona/inspector`: bounded event buffer, redaction, queries, alerts, and a
  dashboard.
- `@arona/deploy-cloudflare`: Cloudflare Worker deployment recipe for Alchemy,
  chat-agnostic across Discord and Slack.

**Tooling**

- `@arona/cli`: the CLI behind `create`, `dev`, `preview`, `doctor`, and
  `deploy`.
- `create-arona-app`: compatibility shim delegating to `@arona/cli`.
- `@arona/devtools`: local control host for pause, time travel, dispatch, and
  MCP.
- `@arona/playground`: no-token Discord/Slack rendering and interaction replay.
- `@arona/copilot`: deterministic spec-to-component tools and an MCP-shaped
  dispatcher.
- `@arona/bench`: seeded micro-benchmark harness (private).

## Repository layout

```text
packages/   shipped libraries and the arona CLI
examples/   runnable bots, type-checked by the workspace
specs/      TLA+ session model and TLC check
docs/       Starlight guides and generated API reference
patches/    effect/ui patches for the pinned Effect release
```

## Sessions and correctness

- Durable stores keep message versions and leases. D1 is the authoritative
  Cloudflare store. KV is eventually consistent, so it fits caches or a single
  writer.
- `DiscordGatewayClient.layerEphemeral` keeps sessions in memory.
  `DiscordGatewayClient.layer` requires a store and resumes messages across
  restarts.
- Every lifecycle has one XState machine and one derived transition table.
  Behavior tests drive real `send` and `waitFor` calls through `@xstate/effect`.
- Property tests cover stores, interaction ids, leases, target coalescing, the
  node tree, and Discord Node/Worker serializer parity.
- `vpx specs/check.ts` model-checks the session protocol with TLC. It needs a
  JRE and downloads `tla2tools.jar` on the first run.

The invariant catalogue is executable: `packages/core/src/invariants.property.test.ts`
holds the reference model, and each store runs the same lifecycle against its
own adapter.

## Observability

Arona records spans, counters, and duration histograms for mounts, sends,
edits, interactions, slash commands, Slack events, and command reloads.

```bash
ARONA_TELEMETRY_CONSOLE=true vpr --filter @arona-ex/counter dev
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 vpr --filter @arona-ex/counter dev
```

`Telemetry.layerFromEnv` reads the standard `OTEL_*` variables. Use
`Telemetry.withSpan` to instrument your own effects with the same operation
metrics. See the [observability guide](https://djobbo.github.io/arona/guides/observability/).

## Examples

- `examples/counter`: the smallest bot, one slash command and one counter
  button.
- `examples/default`: a counter with telemetry and DevTools.
- `examples/simple`: selects, modals, and form fields.
- `examples/rick-and-morty`: an API-backed command with a character picker.
- `examples/slack`: an interactive Block Kit message.
- `examples/serverless`: HTTP interactions with resumable messages.
- `examples/alchemy`: a Discord Worker on Cloudflare.
- `examples/approval`: an approval card with a comment modal.
- `examples/poll`: a live poll with one vote per reader.
- `examples/ticket-triage`: assignment, escalation, resolve, and reopen.

## Documentation

- [First five minutes](https://djobbo.github.io/arona/getting-started/first-five-minutes/)
- [Why Arona](https://djobbo.github.io/arona/getting-started/why-arona/)
- [Choose your deployment](https://djobbo.github.io/arona/getting-started/choose-your-deployment/)
- [Platform parity](https://djobbo.github.io/arona/getting-started/platform-parity/)
- [Commands](https://djobbo.github.io/arona/guides/commands/)
- [Components](https://djobbo.github.io/arona/guides/components/)
- [Sessions](https://djobbo.github.io/arona/guides/sessions/) and
  [resumable messages](https://djobbo.github.io/arona/guides/resumable-messages/)
- [PostgreSQL](https://djobbo.github.io/arona/guides/postgres/) and
  [store conformance](https://djobbo.github.io/arona/guides/store-conformance/)
- [SQLite](https://djobbo.github.io/arona/guides/sqlite/) and
  [Cloudflare](https://djobbo.github.io/arona/guides/cloudflare/)
- [Testing](https://djobbo.github.io/arona/guides/testing/)
- [API reference](https://djobbo.github.io/arona/reference/core/)

## Development

Use `vp` for installs and `vpr` for workspace tasks:

```bash
vp install        # install workspace dependencies
vpr build         # build every package
vpr test          # build packages, then run tests
vpr check         # format, Effect lint, and type diagnostics
vpr check:fallow  # dead code and complexity report
vpr fmt           # rewrite formatting
vpr dev           # watch every package
vpr docs:dev      # run the docs site
```

Run the full gate before you claim a change is ready:

```bash
vpr check && vpr test && vpr build
```

The test task builds the workspace packages first because examples and store
tests import their published entry points.

The gate uses the strict `@effect/tsgo` Oxlint preset and the `tsrs` compiler.
`effecttsgo/unstable-api-usage` stays a warning while `effect/ui` and the OTLP
exporter are unstable, and an `any` or `unknown` in an error channel fails the
gate. `scripts/repo-contract.test.ts` checks the pins, package boundaries,
source policy, and agent-text budget.

## Releases

Nightly builds publish from `main` under the `nightly` tag. Stable releases
publish from a version tag under `latest`.

Use the release script from `main`:

```bash
vpr release 0.0.2 --dry-run
vpr release 0.0.2
```

The script requires a clean tree on `main`, bumps the root and package versions,
commits, pushes `main`, creates the version tag, and pushes the tag. If the
packages already hold the version you want to release, push the tag for that
version instead.

The `Release` workflow runs the gate, checks that every package version matches
the tag, publishes each package with two retries, and attaches the packed
`.tgz` files to a GitHub Release. A failed package does not stop the others, but
the workflow still fails after every package is attempted. Versions already on
npm are skipped, so a partially completed release can be re-run. You can also
create the tag by publishing a GitHub Release in the web UI.

Each package must list `.github/workflows/release.yml` as a trusted publisher.
This is a second trusted publisher beside `nightly-release.yml`.

## Working in this repository

Read [`AGENTS.md`](AGENTS.md) before you change code. It names the gate and the
Effect rules; the mechanical pins, state machine rules, test rules, and package
boundaries live in `scripts/repo-contract.test.ts`.

- Keep provider types out of `@arona/core`.
- Declare lifecycles with XState 6 and host them with `@xstate/effect` when they
  need Effect services, scopes, or cancellation.
- Keep the store lease and session protocol in sync with `specs/`.
- Do not weaken `vite.config.ts`, the `@effect/tsgo` preset, or
  `tsconfig.base.json` to pass a check.
- Nightly releases use npm trusted publishing. Each package lists
  `.github/workflows/nightly-release.yml` as a trusted publisher. A package that
  is not on npm yet needs one `bootstrap` dispatch with `NPM_TOKEN`.

## Status

Arona is pre-release. It pins Effect 4.2.0, XState 6 beta, and Alchemy beta. The
pinned Effect release is patched in `patches/` for the `effect/ui` snapshot,
paint, and control APIs. Regenerate both patches when you bump Effect. See
[`docs/notes/LOCAL-EFFECT.md`](docs/notes/LOCAL-EFFECT.md).

Package changes publish preview builds to
[pkg.pr.new](https://pkg.pr.new/~/djobbo/arona) on every pull request and every
push to `main`.

## License

MIT. See [LICENSE](LICENSE).
