---
name: avoid-target-first-role-package-names
subject: Package names and import specifiers in the Arona monorepo.
requirement: Do not use target-first role package names such as
  `discord-transport` or `slack-transport`.
applicability: Applies to package.json names, workspace manifests, imports,
  docs, examples, templates, scripts, and lockfiles in the Arona repository.
purpose: Prevents target-first names that obscure the capability and conflict
  with the `<capability>-<target>` ordering.
---
The word `transport` may still describe an architectural role in prose, but target-first package names are disallowed.