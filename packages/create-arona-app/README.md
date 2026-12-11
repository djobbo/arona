# create-arona-app

## Why

Existing docs, CI pipelines, and muscle memory still call
`create-arona-app`. This package keeps those entry points working while the
real implementation moves to the unified `arona` CLI.

`create-arona-app` still works, but scaffolding now lives in the
[`arona` CLI](../cli/README.md). Prefer:

```bash
npx @arona/cli create my-bot
# or, after a global install
arona create my-bot
```

Running `create-arona-app my-bot` prints a short notice and delegates to
`arona create`, so existing scripts and documentation keep working. All
templates, prompts, and install behavior come from `@arona/cli`; this package
is a thin compatibility shim.
