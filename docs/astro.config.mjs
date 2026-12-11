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
  { name: "@arona/store-cloudflare", dir: "store-cloudflare" },
  { name: "@arona/store-sqlite", dir: "store-sqlite" },
  { name: "@arona/store-postgres", dir: "store-postgres" },
  { name: "@arona/store-conformance", dir: "store-conformance" },
  { name: "@arona/deploy-cloudflare", dir: "deploy-cloudflare" },
  { name: "@arona/devtools", dir: "devtools" },
  { name: "create-arona-app", dir: "create-arona-app" },
];

const extraEntryPoints = {
  "platform-discord": ["../packages/platform-discord/src/transport/index.ts"],
  "platform-slack": ["../packages/platform-slack/src/transport/index.ts"],
};

const api = packages.map(({ name, dir }) => {
  const [plugin, sidebarGroup] = createStarlightTypeDocPlugin();
  const isCli = dir === "create-arona-app";

  return {
    plugin: plugin({
      entryPoints: isCli
        ? [
            "../packages/create-arona-app/bin/create-arona-app.js",
            "../packages/create-arona-app/scripts/template-config.ts",
          ]
        : [`../packages/${dir}/src/index.ts`, ...(extraEntryPoints[dir] ?? [])],
      tsconfig: isCli ? "../packages/create-arona-app/tsconfig.json" : "./tsconfig.typedoc.json",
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
            { label: "Installation", slug: "getting-started/installation" },
          ],
        },
        {
          label: "Build a bot",
          items: [
            { label: "Discord", slug: "getting-started/discord" },
            { label: "Slack", slug: "getting-started/slack" },
          ],
        },
        {
          label: "Guides",
          items: [
            { label: "Commands", slug: "guides/commands" },
            { label: "Components", slug: "guides/components" },
            { label: "Discord and Slack parity", slug: "guides/platform-parity" },
            { label: "Sessions", slug: "guides/sessions" },
            { label: "Resumable messages", slug: "guides/resumable-messages" },
            { label: "Transports and runtimes", slug: "guides/transports" },
            { label: "Cloudflare D1 and KV", slug: "guides/cloudflare" },
            { label: "SQLite", slug: "guides/sqlite" },
            { label: "PostgreSQL", slug: "guides/postgres" },
            { label: "Observability", slug: "guides/observability" },
            { label: "Testing", slug: "guides/testing" },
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
