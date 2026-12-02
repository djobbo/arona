---
name: no-type-escape-hatches
subject: TypeScript escape-hatch assertions and compiler-error suppression
  directives in project code.
requirement: Never use `as never`, `as unknown`, `as any`, chained assertions
  such as `value as unknown as T`, or `@ts-ignore`/`@ts-expect-error` to bypass
  a type mismatch.
applicability: Applies to project-owned TypeScript source, tests, examples,
  templates, and scripts. Does not restrict `as const`, assertions that only
  widen a value to an already-compatible type, third-party dependency
  declarations, or concrete assertions inside permitted isolated
  runtime-validated adapters or variance helpers.
purpose: Keeps runtime values aligned with their static types and prevents type
  errors hidden at the boundary from becoming production failures.
---

## Avoid

```ts
const interaction = payload as never;
const config = input as unknown as Config;
const value = response as any;

// @ts-expect-error the SDK type is wrong
sdk.send(payload);
```

`as const` remains allowed for literal inference.
