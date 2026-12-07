---
name: arona-package-naming
subject: Package names and import specifiers in the Arona monorepo.
requirement: Name the app-facing package for a platform with the bare platform
  name (`@arona/discord`, `@arona/slack`). Name every supporting package
  `<capability>-<target>` (`@arona/transport-discord`, `@arona/transport-slack`,
  `@arona/store-sqlite`, `@arona/store-cloudflare`, `@arona/deploy-cloudflare`).
  Do not use `adapter-*`, `platform-*`, `provider-*`, or target-first role names
  such as `discord-transport`. Reserve `@arona/ui-<platform>` for future UI-kit
  packages.
applicability: Applies to package.json names, workspace manifests, imports,
  docs, examples, templates, scripts, and lockfiles in the Arona repository.
purpose: Keeps package names predictable, consistent with Effect's
  `<capability>-<target>` packages and Alchemy's bare vendor packages plus
  `<vendor>-<role>` parts, and makes the package users install for a platform
  obvious.
---
Current set: `@arona/core`, `@arona/discord`, `@arona/slack`, `@arona/transport-discord`, `@arona/transport-slack`, `@arona/store-sqlite`, `@arona/store-cloudflare`, `@arona/deploy-cloudflare`, `@arona/devtools`, and the unscoped `create-arona-app` CLI. This replaces the former `adapter-discord`, `adapter-slack`, `platform-discord`, and `platform-slack` names. The words "adapter" and "platform" may still describe architectural roles in prose, but must not appear as package-name prefixes. `@arona/ui-discord` and `@arona/ui-slack` are intentionally left unused for future UI kits.