---
name: supporting-package-capability-target-name
subject: Package names and import specifiers in the Arona monorepo.
requirement: Name every platform-specific supporting package
  `<capability>-<target>` (for example, `@arona/store-sqlite`,
  `@arona/store-cloudflare`, and `@arona/deploy-cloudflare`). Do not create
  separate wire transport packages; expose the wire as the
  `platform-<platform>/transport` subpath.
applicability: Applies to package.json names, workspace manifests, imports,
  docs, examples, templates, scripts, and lockfiles in the Arona repository.
purpose: Keeps supporting packages predictable, consistent with Effect's
  `<capability>-<target>` packages and Alchemy's role-suffixed parts, and keeps
  the wire inside the platform package it belongs to.
---
Examples include `@arona/store-sqlite`, `@arona/store-cloudflare`, and `@arona/deploy-cloudflare`. The former `@arona/transport-discord` and `@arona/transport-slack` packages are now subpaths of `@arona/platform-discord` and `@arona/platform-slack`.
