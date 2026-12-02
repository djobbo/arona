---
name: request-exception-for-untypable-boundaries
subject: External boundaries that cannot be typed soundly and are not covered by
  a permitted isolated concrete assertion.
requirement: Stop and ask for an explicit exception instead of adding an
  assertion or suppression directive.
applicability: Applies to project-owned TypeScript source, tests, examples,
  templates, and scripts. Does not apply when a concrete assertion to the target
  type is permitted inside an isolated runtime-validated adapter or variance
  helper.
purpose: Ensures unresolved typing gaps are escalated rather than hidden with an
  unapproved assertion or suppression.
---
