---
name: effect-native-apis-only
subject: Project-owned TypeScript APIs, internal implementation, examples,
  templates, and tests.
requirement: Expose and use Effect-native values (Effect, Stream, Layer,
  Context.Service, Schema) rather than Promise-based APIs. Do not write
  async/await, Promise constructors, or return Promise from project code;
  compose behavior with Layers and services, model object shapes with Schema,
  and use Effect's native modules (Clock/DateTime, Duration, Queue, Deferred,
  Schedule, Stream) instead of setTimeout, Date.now, or Promise coordination.
applicability: Applies to project-owned TypeScript source, tests, examples, and
  templates. External libraries whose APIs return Promises (Discord/dfx, Slack
  Bolt, Cloudflare bindings, WebCrypto, Vite) may be wrapped at an isolated
  adapter boundary with Effect.tryPromise; the wrapper must immediately expose
  an Effect and must not leak Promise types or async/await into project APIs.
purpose: Keeps the whole codebase Effect-native so dependency injection,
  interruption, retries, tracing, and resource safety compose consistently
  instead of breaking at Promise boundaries.
---

Arona migrated its public render, command, session, REST, gateway, Slack, Cloudflare, CLI, and example entrypoints to Effects. Layers replace process-wide runtimes; Schema defines persisted sessions and typed errors; Deferred/Queue/Semaphore/Scope replace Promise coordination and setTimeout timers. Promise interop is limited to adapter modules for external SDKs.
