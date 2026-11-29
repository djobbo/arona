---
name: permit-variance-bridge-assertions
subject: Concrete type assertions bridging TypeScript variance limitations.
requirement: A concrete assertion to the target type may bridge a TypeScript
  variance limitation only when it has no runtime effect and is isolated in one
  named helper.
applicability: Applies to project-owned TypeScript source, tests, examples,
  templates, and scripts. `as const`, safe widening assertions, third-party
  dependency declarations, and concrete assertions to the target type inside the
  permitted variance helper are unrestricted; `as never`, `as unknown`, `as
  any`, chained assertions, and compiler-error suppression remain prohibited by
  the escape-hatch rule.
purpose: Permits a narrow, named workaround for TypeScript variance limitations
  without allowing assertions to spread into ordinary code.
---

## TypeScript variance bridges

An assertion may bridge a variance limitation with no runtime effect, but isolate it in one named helper.

```ts
const asTelemetryLayer = (layer: unknown): TelemetryLayer => {
  if (typeof layer !== "object" || layer === null) {
    throw new Error("Invalid telemetry layer");
  }
  return layer as TelemetryLayer;
};
```
