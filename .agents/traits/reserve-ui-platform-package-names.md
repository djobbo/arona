---
name: reserve-ui-platform-package-names
subject: Package names and import specifiers in the Arona monorepo.
requirement: Reserve `@arona/ui-<platform>` package names for standalone UI-kit
  packages.
applicability: Applies to package.json names, workspace manifests, imports,
  docs, examples, templates, scripts, and lockfiles in the Arona repository.
purpose: Leaves a clear namespace for future standalone UI kits without
  colliding with the platform packages.
---
`@arona/ui-discord` and `@arona/ui-slack` are reserved for standalone UI kits. If the UI is only the platform's vocabulary, prefer the `platform-<platform>/ui` subpath instead.
