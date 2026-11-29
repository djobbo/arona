---
name: no-manual-tag-discrimination
subject: TypeScript discriminated unions, their constructors, type guards, and
  pattern matching in project code.
requirement: "Never declare a union member with a hand-written `_tag` literal,
  and never discriminate a value with `switch` or `if` on `._tag`. Model
  schema-backed variants with Effect's native tagged-union constructors
  (`Schema.TaggedUnion`/`Schema.TaggedStruct`, or `Schema.toTaggedUnion` over a
  semantic field such as `type`) and narrow or match through their generated
  APIs: `.match`, `.matchOrElse`, `.guards`, `.isAnyOf`, `Schema.is`,
  `Match.tags`/`Match.tagsExhaustive`, or
  `Match.discriminators`/`Match.discriminatorsExhaustive`. Use `Data.TaggedEnum`
  for in-memory sum types. Effect-owned `_tag` values may flow through public
  library APIs, but application code must not author or inspect the field
  directly."
applicability: Applies to project-owned TypeScript source, tests, examples, and
  templates. It does not apply to an external decoded payload before it crosses
  an Effect schema boundary, or to Effect library internals that own their tag
  representation.
purpose: Makes variant handling exhaustive and schema-consistent, keeps
  discriminants aligned with the declared union, and prevents ad-hoc tag strings
  and branch drift.
---

## Avoid

```ts
type Command =
  | { readonly _tag: "Dev"; readonly entry: string }
  | { readonly _tag: "Build"; readonly entry: string }
  | { readonly _tag: "Help" };

switch (command._tag) {
  case "Dev":
    return runDev(command.entry);
  case "Build":
    return runBuild(command.entry);
  case "Help":
    return printUsage();
}
```

## Prefer a schema-owned tagged union

```ts
import { Schema } from "effect";

const Command = Schema.TaggedUnion({
  Dev: { entry: Schema.String },
  Build: { entry: Schema.String },
  Help: {},
});

const handle = Command.match({
  Dev: (command) => runDev(command.entry),
  Build: (command) => runBuild(command.entry),
  Help: () => printUsage(),
});
```

Use `Command.guards.Dev(command)`, `Command.isAnyOf(["Dev", "Build"])(command)`, or `Schema.is(Command.cases.Dev)(command)` when a guard is clearer than a matcher.

## Prefer a semantic discriminant when `_tag` is not the domain field

```ts
const Command = Schema.Union([
  Schema.Struct({ type: Schema.tag("Dev"), entry: Schema.String }),
  Schema.Struct({ type: Schema.tag("Build"), entry: Schema.String }),
  Schema.Struct({ type: Schema.tag("Help") }),
]).pipe(Schema.toTaggedUnion("type"));

const handle = Match.type<typeof Command.Type>().pipe(
  Match.discriminatorsExhaustive("type")({
    Dev: (command) => runDev(command.entry),
    Build: (command) => runBuild(command.entry),
    Help: () => printUsage(),
  }),
);
```

## In-memory sum types

```ts
import { Data, Match } from "effect";

const Command = Data.TaggedEnum<{
  Dev: { entry: string };
  Build: { entry: string };
  Help: {};
}>();

const handle = Match.type<Data.TaggedEnum.Value<typeof Command>>().pipe(
  Match.tagsExhaustive({
    Dev: (command) => runDev(command.entry),
    Build: (command) => runBuild(command.entry),
    Help: () => printUsage(),
  }),
);
```
