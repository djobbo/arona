---
name: avoid-adapter-and-provider-package-prefixes
subject: Package names and import specifiers in the Arona monorepo.
requirement: Do not use `adapter-*` or `provider-*` package-name prefixes.
applicability: Applies to package.json names, workspace manifests, imports,
  docs, examples, templates, scripts, and lockfiles in the Arona repository.
purpose: Avoids role-label prefixes that conflict with the approved
  `platform-<platform>` and `<capability>-<target>` naming scheme.
---
The word `adapter` may still describe an architectural role in prose, but package names follow the naming rules.