---
name: reserve-ui-platform-package-names
subject: Package names and import specifiers in the Arona monorepo.
requirement: Reserve `@arona/ui-<platform>` package names for future UI-kit packages.
applicability: Applies to package.json names, workspace manifests, imports,
  docs, examples, templates, scripts, and lockfiles in the Arona repository.
purpose: Leaves a clear namespace for future UI-kit packages without colliding
  with current platform or transport packages.
---
`@arona/ui-discord` and `@arona/ui-slack` are intentionally left unused for future UI kits.