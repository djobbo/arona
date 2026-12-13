# Arona vX.Y.Z

<!--
Changeset-free release notes. Copy this file into the GitHub release body (or
`gh release create --notes-file`) and delete the comments. Keep each section to
a few bullets; link to docs instead of repeating them.
-->

## Highlights

- One or two sentences on the user-visible change.
- Why it matters, not which file moved.

## Packages

| Package                   | Change |
| ------------------------- | ------ |
| `@arona/core`             |        |
| `@arona/platform-discord` |        |
| `@arona/platform-slack`   |        |
| `@arona/tenancy`          |        |

Add or remove rows for the packages that actually changed. Every published
package shares this version.

## Breaking changes

- None.

<!-- Otherwise: what breaks, who is affected, and the migration step. -->

## Verification

- `vpr swarm:verify`
- `vpr publish:packages latest --dry-run`

## Notes

- Known gaps, follow-ups, or upgrade hints.
