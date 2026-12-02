---
name: prefer-effect-native-infrastructure
subject: Infrastructure adapters and runtime primitives in Effect projects
requirement: Use Effect-native modules and their official adapters instead of
  hand-written equivalents. In particular, use effect/sql with the matching
  driver (@effect/sql-sqlite-node for Node SQLite and @effect/sql-d1 for
  Cloudflare D1) and effect/process with the platform spawner for child
  processes.
applicability: TypeScript projects that depend on Effect, including Arona.
  Applies when choosing or replacing database, process, queue, cache, telemetry,
  or other infrastructure code.
purpose: Keep I/O, tracing, resource scopes, and typed errors inside the Effect
  runtime, and avoid maintaining parallel implementations of standard
  infrastructure.
---
The user approved replacing Arona's hand-written SQLite/D1 SQL and node:child_process supervisor code with Effect SQL and Effect process. Use the adapter version that matches the pinned Effect version, for example @effect/sql-d1 4.2.0 with Effect 4.2.0.