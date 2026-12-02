---
name: resolve-type-mismatches-soundly
subject: Type mismatches in project code that are not covered by a permitted
  isolated concrete assertion.
requirement: Resolve the mismatch with runtime validation
  (`Schema.decodeUnknown`, `Schema.decodeUnknownSync`, `Schema.is`), a type
  guard, a sound adapter type, generics, or `satisfies` rather than an
  escape-hatch assertion or suppression directive.
applicability: Applies to project-owned TypeScript source, tests, examples,
  templates, and scripts. Does not apply when a concrete assertion to the target
  type is permitted inside an isolated runtime-validated adapter or variance
  helper.
purpose: Keeps runtime values aligned with their static types and prevents type
  errors hidden at the boundary from becoming production failures.
---

## Prefer runtime validation

```ts
const config = Schema.decodeUnknownSync(Config)(input);

if (Schema.is(Config)(input)) {
  return input;
}

throw new Error("Invalid config");
```

## Prefer a typed adapter at external boundaries

```ts
const toSdkPayload = (value: unknown): SdkPayload => {
  if (!isSdkPayload(value)) throw new Error("Invalid SDK payload");
  return value;
};

sdk.send(toSdkPayload(payload));
```

## Prefer satisfies when the value is already correct

```ts
const command = {
  type: "build",
  entry: "src/index.ts",
} satisfies Command;
```
