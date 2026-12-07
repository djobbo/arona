---
name: supporting-package-capability-target-name
subject: Package names and import specifiers in the Arona monorepo.
requirement: Name every platform-specific supporting package
  `<capability>-<target>` (for example, `@arona/transport-discord`,
  `@arona/transport-slack`, `@arona/store-sqlite`, `@arona/store-cloudflare`,
  and `@arona/deploy-cloudflare`).
applicability: Applies to package.json names, workspace manifests, imports,
  docs, examples, templates, scripts, and lockfiles in the Arona repository.
purpose: Keeps supporting packages predictable and consistent with Effect's
  `<capability>-<target>` packages and Alchemy's role-suffixed parts.
---
Examples include `@arona/transport-discord`, `@arona/transport-slack`, `@arona/store-sqlite`, `@arona/store-cloudflare`, and `@arona/deploy-cloudflare`.