# Alchemy Cloudflare example

A Discord application deployed as a Cloudflare Worker with
[Alchemy](https://alchemy.run), D1, and KV. It receives interactions over
Discord's HTTP endpoint and resumes message state from D1.

## Deploy

Configure the Cloudflare provider first if this machine has no Alchemy profile:

```sh
alchemy profile edit --add Cloudflare
```

Then deploy:

```sh
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
export DISCORD_APP_TOKEN=...
export DISCORD_PUBLIC_KEY=...

pnpm --filter @arona-ex/alchemy deploy
```

The stack creates:

- a D1 database (`src/resources.ts`) with the migrations from `packages/store-cloudflare/migrations`
- a KV namespace (`src/resources.ts`) for optional caching
- a Worker declared by `Worker` from `@arona/deploy-cloudflare` in `src/worker.ts`

`Worker` binds D1/KV and passes them to the `layer` callback. `src/worker.ts`
builds the `DiscordWorkerClient` and the HTTP interactions handler on top of
those resources, so there is no hand-written Worker module to keep in sync. The
same deployment package serves Slack's HTTP client; only the layer and request
handler change.

After deploy, set the printed Worker URL (the `/` route) as the Discord
application's Interactions Endpoint URL. Gateway and HTTP interactions are
mutually exclusive; leave the gateway disconnected for this app.

## Commands

`src/counter.ts` builds a Worker command descriptor with plain JSON. The
runtime registers the command's component at startup, so a cold button click
can resume the message.

Register the command JSON with Discord once:

```sh
pnpm --filter @arona-ex/alchemy register
```

This uses `registerWorkerCommands`, backed by dfx's bulk command
endpoint. Use `DISCORD_DEV_GUILD_ID` for guild-scoped registration.

## Slow work

`Worker` uses inline mode: it supports modals but must
finish within Discord's three-second deadline. For deferred processing, build
a raw Worker with `createInteractionsHandler({ defer: true, background:
(work) => ctx.waitUntil(work) })` and the same D1/KV resources.

## Limitations

- Canvas and File need a pre-rendered `url`; uploaded buffers are not supported by the Worker profile.
- KV is bound for custom clients; the default D1-backed client does not use it as a cache.
- Alchemy v2 is beta; pin the versions in `package.json`.
