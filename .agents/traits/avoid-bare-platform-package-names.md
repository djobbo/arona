---
name: avoid-bare-platform-package-names
subject: Package names and import specifiers in the Arona monorepo.
requirement: Do not use bare platform names as package names, such as
  `@arona/discord` or `@arona/slack`.
applicability: Applies to package.json names, workspace manifests, imports,
  docs, examples, templates, scripts, and lockfiles in the Arona repository.
purpose: Prevents ambiguous or collision-prone package names and reserves the
  platform identity for the approved `platform-<platform>` app-facing package.
---
These are the short-lived names replaced by `@arona/platform-discord` and `@arona/platform-slack`.