# @arona/copilot

Authoring tools for Arona, shaped for a model to call and safe to call without
one.

Two things are deliberately separate:

- **The mapper is deterministic.** A small typed spec becomes Arona component
  source with no model, no network, no clock, and no hidden state. The same spec
  always produces the same bytes, so output can be snapshotted, reviewed, and
  committed.
- **A model is optional.** `CodeModel` is a narrow seam a host can plug in. Its
  only production use here is proposing a _spec_ (or an explanation) that is then
  decoded against a closed schema. A bad answer is rejected; it never becomes
  code.

## Why

Writing a correct Arona component means knowing the Effect UI model shape, the
Discord/Slack vocabulary, modal structure, and platform limits. That is a lot of
detail to repeat for patterns every bot has: a counter, a poll, an approval, a
paginated list, a form, a settings panel. The mapper encodes those patterns once,
with their limits, and the MCP tools expose the same knowledge plus validation,
repair, and migration to an authoring agent.

## Quick start

```ts
import { Effect } from "effect";
import { renderSpec } from "@arona/copilot";

const program = renderSpec({
  pattern: "counter",
  name: "Counter",
  label: "Deploys",
  initial: 0,
  step: 1,
  command: { name: "counter", description: "Count deploys" },
});

const rendered = Effect.runSync(program);
console.log(rendered.filename); // counter.ts
console.log(rendered.source); // complete TypeScript module
```

Everything committed under `fixtures/` is the mapper's exact output for
`fixtures/specs.ts` and `fixtures/sketches.ts`. The fixture files are included in
`tsconfig.json`, so `vp check` type-checks generated code against
`@arona/platform-discord`, and the tests fail if generation drifts by one byte.

### Supported patterns

| pattern      | what it renders                                            |
| ------------ | ---------------------------------------------------------- |
| `counter`    | increment/reset buttons and a live count                   |
| `poll`       | one select menu with 2–25 options and a selection model    |
| `approval`   | approve/deny buttons that lock after a decision            |
| `pagination` | first/previous/next/last controls with clamping            |
| `form`       | a modal with 1–5 labels, text, paragraph, checkbox, select |
| `settings`   | one section per boolean toggle with On/Off buttons         |

Specs also carry an optional `command: { name, description }`; when present the
generated file exports a `SlashCommand` wired to the component.

## MCP wiring

`toolDescriptors` is the `tools/list` payload; `dispatch` is `tools/call`.
Everything is in-process and synchronous unless a handler says otherwise, so a
server can stay small:

```ts
import { Cause, Effect, Exit } from "effect";
import { dispatch, toolDescriptors } from "@arona/copilot";

// tools/list
const listTools = { tools: toolDescriptors };

// tools/call
const callTool = (name: string, args: unknown) => {
  const exit = Effect.runSyncExit(dispatch(name, args));
  return Exit.match(exit, {
    onSuccess: (result) => ({
      content: [{ type: "text", text: result.text }],
      structuredContent: JSON.parse(result.json),
    }),
    onFailure: (cause) => ({
      isError: true,
      content: [{ type: "text", text: Cause.pretty(cause) }],
    }),
  });
};
```

A Promise-based MCP SDK only needs `Effect.runPromise` at that boundary; the
package itself has no Promise API.

### Tools

| name                         | input                          | output                                                |
| ---------------------------- | ------------------------------ | ----------------------------------------------------- |
| `list_components`            | `platform?`, `query?`          | component catalog with options and "use when"         |
| `render_component_spec`      | `{ spec }`                     | file name, source, elements, notes or `SpecInvalid`   |
| `validate_component_tree`    | `platform`, `nodes[]`          | `valid`, `nodeCount`, path-scoped errors and warnings |
| `explain_payload`            | `platform`, `payload`          | summary, counts, interactive ids, warnings            |
| `repair_serialization_error` | `platform`, `message`          | diagnosis, ordered edits, hint, example               |
| `migrate_handler_sketch`     | `framework`, `sketch`, `name?` | spec, generated code, notes, unmapped signals         |

All descriptors are annotated `readOnlyHint: true`, `openWorldHint: false`.

Inputs are decoded with `onExcessProperty: "error"`, so an unknown key is a
`ToolInputInvalid`, not silently dropped. Domain refusals keep their own error
type (`SpecInvalid`, `SketchUnsupported`, `PayloadUnsupported`).

## Optional model

```ts
import { Effect } from "effect";
import { constant, proposeSpec, renderSpec } from "@arona/copilot";

const model = constant(JSON.stringify({ pattern: "counter", name: "ClickCounter", initial: 3 }));

const program = Effect.gen(function* () {
  const spec = yield* proposeSpec(model, "a counter that starts at three");
  return yield* renderSpec(spec);
});
```

`CodeModel` is just:

```ts
interface CodeModel {
  readonly name: string;
  readonly complete: (request: {
    task: string;
    system: string;
    prompt: string;
  }) => Effect.Effect<{ text: string }, ModelUnavailable>;
}
```

`fake({ "propose-spec": "..." })` records requests in a `Ref` and never leaves
the process. Model answers are parsed as JSON and decoded strictly: unknown keys,
missing keys, malformed JSON, and empty answers are `ModelOutputInvalid`. One
Markdown fence around the answer is tolerated and stripped.

There is **no provider adapter and no AI SDK dependency**. A host that wants a
live model writes the adapter.

## Safe by default

- No network, no filesystem writes, no provider SDK, no clock.
- The mapper only emits source; it never evaluates it.
- Tool descriptors declare read-only, non-destructive, closed-world operations.
- Every input is schema-checked; invalid input is refused with a typed error
  that names the field or path.
- Tree validation and payload explanation are bounded (depth 32, 5,000 nodes).
- Generated source is deterministic and snapshot-tested, and the committed
  fixtures are type-checked.

## Limits

- The mapper supports six patterns. It does not infer a component from arbitrary
  prose without a model, and even with a model it only accepts one of the six
  spec shapes.
- The tree validator mirrors the serializers' rules for the Arona vocabulary; a
  platform adding a component needs a matching rule here. Discord's nested
  container restriction is enforced even though the serializer would emit it.
- Payload explanation describes wire JSON heuristically: it counts typed
  objects and extracts `custom_id`/`action_id`; it does not re-implement
  platform validation.
- Repair suggestions are advisory. They are not applied to a tree, because the
  tree lives in the caller's process.
- Sketch migration is a pattern match over handler text, not a parser. It
  recognises the documented discord.js and Bolt shapes, maps them to a spec, and
  refuses the rest. Arbitrary handler logic, authorisation, embeddings, and
  persistence are reported as `unmapped`.
- The model seam validates output; it does not retry, repair, or rank. A wrong
  proposal is a refusal, and the deterministic mapper is still available.

## Development

```sh
vpr --filter @arona/copilot check:types
vpr --filter @arona/copilot check:lint
vpr --filter @arona/copilot test
vpr --filter @arona/copilot build
```
