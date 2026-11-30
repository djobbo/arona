// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

import tailwindcss from "@tailwindcss/vite";

// https://astro.build/config
export default defineConfig({
  integrations: [
    starlight({
      title: "Arona Documentation",
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/djobbo/arona" }],
      sidebar: [
        {
          label: "Guides",
          items: [
            { label: "Overview", slug: "guides/overview" },
            { label: "Resumable messages", slug: "guides/resumable-messages" },
            { label: "Cloudflare D1 and KV", slug: "guides/cloudflare" },
            { label: "SQLite", slug: "guides/sqlite" },
          ],
        },
        {
          label: "Reference",
          items: [{ autogenerate: { directory: "reference" } }],
        },
      ],
      customCss: ["./src/styles/global.css"],
    }),
  ],

  vite: {
    plugins: [tailwindcss()],
  },
});
