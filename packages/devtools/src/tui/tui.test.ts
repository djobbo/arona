import * as Inspector from "@effect/ui-devtools/Inspector";
import type * as Watch from "@effect/ui-devtools/Watch";
import { TestOpenTuiEvents } from "@effect/ui-opentui/testing";
import { Effect, Layer, Stream } from "effect";
import type * as MessageLog from "effect/ui/MessageLog";
import { TestHost } from "effect/ui/testing";
import { describe, expect, it } from "vite-plus/test";
import { Tui } from "./index.ts";

const testLayer = Layer.merge(TestHost.layer(), TestOpenTuiEvents.layer);

const at = 1_700_000_000_000;
const session = "session-1";

const frames: ReadonlyArray<MessageLog.WireEntry> = [
  { _tag: "SessionStarted", seq: 1, at, session, app: "Greeter" },
  {
    _tag: "Mounted",
    seq: 2,
    at: at + 1,
    session,
    instance: 1,
    component: "Greeter",
    path: "/Greeter",
    props: {},
    model: { name: "ab" },
    commands: [],
    events: [],
    adopted: true,
  },
  {
    _tag: "Update",
    seq: 3,
    at: at + 2,
    session,
    instance: 1,
    component: "Greeter",
    path: "/Greeter",
    source: { _tag: "Dispatch" },
    message: { _tag: "Typed", value: "abc" },
    props: {},
    model: { name: "abc" },
    commands: [],
    events: [],
    lists: [],
    sends: [],
  },
  {
    _tag: "Update",
    seq: 4,
    at: at + 3,
    session,
    instance: 1,
    component: "Greeter",
    path: "/Greeter",
    source: { _tag: "Dispatch" },
    message: { _tag: "Typed", value: "abcd" },
    props: {},
    model: { name: "abcd" },
    commands: [],
    events: [],
    lists: [],
    sends: [],
  },
];

const mount = Effect.gen(function* () {
  const inspector = Inspector.make({ size: 100 });
  inspector.ingest(frames);
  const watch: Watch.Watch = {
    inspector,
    origin: () => at,
    changes: Stream.empty,
  };
  const root = yield* TestHost.mount(Tui, { watch });
  yield* TestHost.settle;
  return { inspector, root };
});

describe("Arona DevTools TUI", () => {
  it("follows the newest session and moves through the timeline", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { root } = yield* mount;
        const initial = root.model();
        yield* TestOpenTuiEvents.pressKey("down");
        yield* TestHost.settle;
        const oldest = root.model();
        yield* TestOpenTuiEvents.pressKey("down");
        yield* TestHost.settle;
        const newer = root.model();
        yield* TestOpenTuiEvents.pressKey("up");
        yield* TestHost.settle;
        const back = root.model();
        return { initial, oldest, newer, back };
      }).pipe(Effect.provide(testLayer), Effect.scoped),
    );

    expect(result.initial?.session).toBe(session);
    expect(result.initial?.selected).toBeNull();
    expect(result.oldest?.selected).toBe(4);
    expect(result.newer?.selected).toBe(3);
    expect(result.back?.selected).toBe(4);
  });

  it("changes the filter and clears the session buffer", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const { inspector, root } = yield* mount;
        yield* TestOpenTuiEvents.pressKey("f");
        yield* TestHost.settle;
        const filtered = root.model();
        yield* TestOpenTuiEvents.pressKey("c");
        yield* TestHost.settle;
        const cleared = root.model();
        return {
          filtered,
          cleared,
          entries: inspector.sessions()[0]?.entries().length,
        };
      }).pipe(Effect.provide(testLayer), Effect.scoped),
    );

    expect(result.filtered?.filter).toBe("commands");
    expect(result.filtered?.selected).toBeNull();
    expect(result.cleared?.selected).toBeNull();
    expect(result.entries).toBe(0);
  });
});
