import { strict } from "@effect/tsgo/oxlint-presets";
import { defineConfig } from "vite-plus";
import { configDefaults } from "vite-plus/test/config";

export default defineConfig({
  fmt: {},
  lint: {
    extends: [strict],
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: {
      "vite-plus/prefer-vite-plus-imports": "error",
      // The strict preset promotes this to an error. Arona intentionally uses
      // unstable Effect APIs (effect/http, SecureRandom, the OTLP exporter),
      // so keep the diagnostic visible without failing every check.
      // `effect/ui` is allowed as an experimental API in tsconfig.base.json.
      "effecttsgo/unstable-api-usage": "warn",
      // Ratstack fence: an `any`/`unknown` error or requirements channel hides
      // the interface. Targeted overrides live at erased external boundaries
      // with a written reason.
      "effecttsgo/any-unknown-in-error-context": "error",
    },
    options: { typeAware: true, typeCheck: true },
    ignorePatterns: ["**/dist/**", "**/templates/**", "docs/**", "**/.astro/**", "**/.agents/**"],
  },
  test: {
    exclude: [...configDefaults.exclude, "**/.agents/**"],
    isolate: false,
  },
});
