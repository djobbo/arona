// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import { createStarlightTypeDocPlugin } from "starlight-typedoc";

// Generated API reference lives under `src/content/docs/reference/` and is
// gitignored. Each package gets its own plugin instance so its pages keep a
// stable URL (`/reference/<package>/...`) and a failure names the package.
const packages = [
  { name: "@arona/core", dir: "core" },
  { name: "@arona/platform-discord", dir: "platform-discord" },
  { name: "@arona/platform-slack", dir: "platform-slack" },
  { name: "@arona/platform-teams", dir: "platform-teams" },
  { name: "@arona/store-cloudflare", dir: "store-cloudflare" },
  { name: "@arona/store-sqlite", dir: "store-sqlite" },
  { name: "@arona/store-postgres", dir: "store-postgres" },
  { name: "@arona/store-conformance", dir: "store-conformance" },
  { name: "@arona/tenancy", dir: "tenancy" },
  { name: "@arona/deploy-cloudflare", dir: "deploy-cloudflare" },
  { name: "@arona/devtools", dir: "devtools" },
  { name: "@arona/cli", dir: "cli" },
];

const extraEntryPoints = {
  "platform-discord": ["../packages/platform-discord/src/transport/index.ts"],
  "platform-slack": ["../packages/platform-slack/src/transport/index.ts"],
};

const api = packages.map(({ name, dir }) => {
  const [plugin, sidebarGroup] = createStarlightTypeDocPlugin();
  const isCli = dir === "cli";

  return {
    plugin: plugin({
      entryPoints: isCli
        ? ["../packages/cli/src/index.ts"]
        : [`../packages/${dir}/src/index.ts`, ...(extraEntryPoints[dir] ?? [])],
      tsconfig: isCli ? "../packages/cli/tsconfig.json" : "./tsconfig.typedoc.json",
      output: `reference/${dir}`,
      // Each package exports a lot; keep the sidebar to one collapsed row per
      // package instead of hundreds of expanded class links.
      sidebar: { label: name, collapsed: true },
      typeDoc: {
        // Emit `index.md` so each package group has a clean landing page at
        // `/reference/<package>/` instead of `/reference/<package>/readme/`.
        entryFileName: "index",
        // `vpr check:types` already type-checks the workspace; skip TypeDoc's
        // duplicate program check to keep the docs build short.
        skipErrorChecking: true,
        // Effect's internal re-exports are not part of this site; their
        // cross-reference warnings would otherwise drown the build output.
        validation: { notExported: false },
      },
    }),
    sidebarGroup,
  };
});

// https://astro.build/config
export default defineConfig({
  site: "https://djobbo.github.io",
  base: "/arona",
  integrations: [
    starlight({
      title: "Arona Documentation",
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/djobbo/arona" }],
      plugins: api.map(({ plugin }) => plugin),
      sidebar: [
        {
          label: "Start here",
          items: [
            { label: "Why Arona", slug: "getting-started/why-arona" },
            { label: "First five minutes", slug: "getting-started/first-five-minutes" },
            { label: "Installation", slug: "getting-started/installation" },
            { label: "Choose your deployment", slug: "getting-started/choose-your-deployment" },
          ],
        },
        {
          label: "Platforms",
          items: [
            { label: "Discord", slug: "getting-started/discord" },
            { label: "Slack", slug: "getting-started/slack" },
            { label: "Microsoft Teams", slug: "getting-started/teams" },
            {
              label: "Telegram",
              slug: "getting-started/telegram",
              badge: { text: "preview", variant: "note" },
            },
            { label: "Platform parity", slug: "getting-started/platform-parity" },
          ],
        },
        {
          label: "Build",
          items: [
            { label: "Commands", slug: "guides/commands" },
            { label: "Components", slug: "guides/components" },
            { label: "Discord and Slack parity", slug: "guides/platform-parity" },
            { label: "Sessions", slug: "guides/sessions" },
            { label: "Resumable messages", slug: "guides/resumable-messages" },
            { label: "Durable timers", slug: "guides/timers" },
            {
              label: "Agents",
              slug: "guides/agents",
              badge: { text: "preview", variant: "note" },
            },
            {
              label: "Workflows",
              slug: "guides/workflow",
              badge: { text: "preview", variant: "note" },
            },
            {
              label: "Component kit",
              slug: "guides/component-kit",
              badge: { text: "preview", variant: "note" },
            },
            {
              label: "Localization",
              slug: "guides/i18n",
              badge: { text: "preview", variant: "note" },
            },
          ],
        },
        {
          label: "Recipes",
          items: [
            { label: "Approval", slug: "recipes/approval" },
            { label: "Poll", slug: "recipes/poll" },
            { label: "Ticket triage", slug: "recipes/ticket-triage" },
          ],
        },
        {
          label: "Production",
          items: [
            { label: "PostgreSQL", slug: "guides/postgres" },
            { label: "SQLite", slug: "guides/sqlite" },
            { label: "Cloudflare D1 and KV", slug: "guides/cloudflare" },
            { label: "Store conformance", slug: "guides/store-conformance" },
            { label: "Tenancy", slug: "guides/tenancy" },
            {
              label: "Arona Cloud",
              slug: "guides/arona-cloud",
              badge: { text: "preview", variant: "note" },
            },
            { label: "Observability", slug: "guides/observability" },
            { label: "Reliability", slug: "guides/reliability" },
            {
              label: "Inspector",
              slug: "guides/inspector",
              badge: { text: "preview", variant: "note" },
            },
            { label: "Transports and runtimes", slug: "guides/transports" },
          ],
        },
        {
          label: "Business",
          items: [
            {
              label: "Monetization",
              slug: "guides/monetization",
              badge: { text: "preview", variant: "note" },
            },
            {
              label: "Enterprise governance",
              slug: "guides/enterprise",
              badge: { text: "preview", variant: "note" },
            },
          ],
        },
        {
          label: "Tools",
          items: [
            { label: "Testing", slug: "guides/testing" },
            {
              label: "Testing kit",
              slug: "guides/testing-kit",
              badge: { text: "preview", variant: "note" },
            },
            {
              label: "Playground",
              slug: "guides/playground",
              badge: { text: "preview", variant: "note" },
            },
            {
              label: "Copilot",
              slug: "guides/copilot",
              badge: { text: "preview", variant: "note" },
            },
          ],
        },
        {
          label: "API reference",
          items: api.map(({ sidebarGroup }) => sidebarGroup),
        },
      ],
      customCss: ["./src/styles/global.css"],
    }),
  ],
});
