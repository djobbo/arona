# Arona docs

Starlight documentation for Arona, deployed to GitHub Pages at
<https://djobbo.github.io/arona/>.

```bash
pnpm install
pnpm dev
pnpm build
```

Run from the repository root with `pnpm docs:dev` / `pnpm docs:build`, or from
this folder with `pnpm dev` / `pnpm build`.

## Layout

- `src/content/docs/getting-started/` — why Arona, installation, and one page
  per platform (Discord, Slack).
- `src/content/docs/guides/` — commands, components, sessions, stores,
  observability, and testing.
- `src/content/i18n/` — Starlight UI overrides; `en.json` is currently empty.
- `src/content/docs/reference/<package>/` — **generated** by `starlight-typedoc`
  from each package's `src/index.ts` on every dev start and build. The directory
  is gitignored; edit the package source, not these files.
- `notes/` — internal engineering notes (state machines, invariants,
  benchmarking, local Effect builds, linting). These are repo-only and are not
  published; `docs/` is for the public API surface.

## Design

`src/styles/global.css` ports the Effect website design system
(`apps/web/DESIGN.md` in `Effect-TS/website`): zinc neutrals, emerald as the
only brand accent, Inter for prose, JetBrains Mono for code, and the same type
scale. Values are tokens mapped onto Starlight's `--sl-color-*` variables. Do
not hard-code colours in page-level styles.

The rules are unlayered on purpose. Starlight defines its defaults in
`@layer starlight.base`, and unlayered declarations win regardless of bundle
order.

## Snippets

Prefer importing real files with Vite's `?raw` suffix instead of pasting code
that can drift:

```mdx
import { Code } from "@astrojs/starlight/components";
import counterExample from "../../../../../examples/counter/src/index.ts?raw";

<Code code={counterExample} lang="ts" title="examples/counter/src/index.ts" />
```

The example is type-checked by the workspace gate, so a broken sample fails
`vpr check:types` before it reaches the site.

## Deployment

`.github/workflows/docs.yml` builds `docs/` and publishes `docs/dist` with
GitHub Pages. Pull requests build only. `astro.config.mjs` sets
`site: https://djobbo.github.io` and `base: /arona`, so use root-relative links
from the page (`../installation/`), never `/guides/...`.

Repository settings need **Pages → Build and deployment → Source: GitHub
Actions** enabled once.
