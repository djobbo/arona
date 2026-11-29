---
name: no-type-escape-hatches
subject: TypeScript type assertions, explicit any assertions, and compiler-error
  suppression in project code.
requirement: Never use `as never`, `as unknown`, `as any`, chained assertions
  such as `value as unknown as T`, or `@ts-ignore`/`@ts-expect-error` to bypass
  a type mismatch. Resolve the mismatch with runtime validation
  (`Schema.decodeUnknown`, `Schema.decodeUnknownSync`, `Schema.is`), a type
  guard, a sound adapter type, generics, or `satisfies`. If an external boundary
  cannot be typed soundly, stop and ask for an explicit exception instead of
  adding an assertion or suppression directive.
applicability: Applies to project-owned TypeScript source, tests, examples,
  templates, and scripts. It does not restrict `as const`, assertions that only
  widen a value to an already-compatible type, or assertions inside third-party
  dependency declarations.
purpose: Keeps runtime values aligned with their static types and prevents type
  errors that are hidden at the boundary from becoming production failures.
---
## Avoid

```ts
const interaction = payload as never
const config = input as unknown as Config
const value = response as any

// @ts-expect-error the SDK type is wrong
sdk.send(payload)
```

## Prefer runtime validation

```ts
const config = Schema.decodeUnknownSync(Config)(input)

if (Schema.is(Config)(input)) {
  return input
}

throw new Error("Invalid config")
```

## Prefer a typed adapter at external boundaries

```ts
const toSdkPayload = (value: unknown): SdkPayload => {
  if (!isSdkPayload(value)) throw new Error("Invalid SDK payload")
  return value
}

sdk.send(toSdkPayload(payload))
```

## Prefer satisfies when the value is already correct

```ts
const command = {
  type: "build",
  entry: "src/index.ts",
} satisfies Command
```

`as const` remains allowed for literal inference.