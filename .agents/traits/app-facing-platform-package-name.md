---
name: app-facing-platform-package-name
subject: Package names and import specifiers in the Arona monorepo.
requirement: Name the app-facing package for a platform `platform-<platform>`
  (for example, `@arona/platform-discord` and `@arona/platform-slack`).
applicability: Applies to package.json names, workspace manifests, imports,
  docs, examples, templates, scripts, and lockfiles in the Arona repository.
purpose: Keeps the package users install for a platform obvious and keeps the
  app-facing platform integration distinct from wire transport.
---
Current set: `@arona/core`, `@arona/platform-discord`, `@arona/platform-slack`, `@arona/transport-discord`, `@arona/transport-slack`, `@arona/store-sqlite`, `@arona/store-cloudflare`, `@arona/deploy-cloudflare`, `@arona/devtools`, and the unscoped `create-arona-app` CLI. `platform-*` is the UI host (vocabulary, components, renderer, commands, clients); `transport-*` is the wire (REST, gateway, Socket Mode, Web API, signatures). The words `adapter`, `platform`, and `transport` may still describe architectural roles in prose, but package names follow these traits. This replaces the former `adapter-*` names and the short-lived bare `@arona/discord` / `@arona/slack` names.