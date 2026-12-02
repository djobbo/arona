---
name: pin-github-action-versions
subject: "`uses:` action references in GitHub Actions workflow files."
requirement: Pin every action to an exact release tag including the patch
  version (for example `actions/checkout@v7.0.1`), or to a commit SHA. Do not
  use moving major tags such as `@v4` or floating ranges.
applicability: Applies to all workflow `uses:` entries, including first-party
  `actions/*`, `github/*`, and third-party actions.
purpose: Keeps CI runs reproducible and auditable, so a tag moving upstream
  cannot silently change workflow behavior.
---
