---
name: permit-runtime-validated-adapter-assertions
subject: Concrete type assertions to a target type inside runtime-validated adapters.
requirement: A concrete assertion to the target type is permitted only when it
  is isolated in an adapter that runtime-checks the value before returning the
  target type.
applicability: Applies to project-owned TypeScript source, tests, examples,
  templates, and scripts. `as const`, safe widening assertions, third-party
  dependency declarations, and concrete assertions to the target type inside the
  permitted adapter are unrestricted; `as never`, `as unknown`, `as any`,
  chained assertions, and compiler-error suppression remain prohibited by the
  escape-hatch rule.
purpose: Allows a narrow, auditable adapter at external boundaries while keeping
  runtime values checked before they receive the target static type.
---

## Runtime-validated adapter

Concrete assertions are allowed only behind a structural runtime check.

```ts
const asSdkPayload = (value: unknown): SdkPayload => {
  if (!isRecord(value) || typeof value["type"] !== "number") {
    throw new Error("Invalid SDK payload");
  }
  return value as SdkPayload;
};

sdk.send(asSdkPayload(payload));
```
