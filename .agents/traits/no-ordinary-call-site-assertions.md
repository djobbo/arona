---
name: no-ordinary-call-site-assertions
subject: Concrete type assertions at ordinary call sites in project code.
requirement: Never add a concrete type assertion at an ordinary call site;
  permitted concrete assertions must be confined to isolated runtime-validated
  adapters or variance helpers.
applicability: Applies to project-owned TypeScript source, tests, examples,
  templates, and scripts. Does not restrict `as const`, assertions that only
  widen a value to an already-compatible type, third-party dependency
  declarations, or concrete assertions inside permitted adapters or variance
  helpers.
purpose: Prevents assertions from bypassing type checking at ordinary call sites
  where no boundary validation or variance rationale is isolated.
---
