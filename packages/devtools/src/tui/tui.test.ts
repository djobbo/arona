import * as Inspector from "@effect/ui-devtools/Inspector";
import type * as Watch from "@effect/ui-devtools/Watch";
import { TestOpenTuiEvents } from "@effect/ui-opentui/testing";
import { Effect, Layer, Stream } from "effect";
import type * as MessageLog from "effect/ui/MessageLog";
import { TestHost } from "effect/ui/testing";
import { describe, expect, it } from "vite-plus/test";
import { Tui, TuiMessage } from "./index.ts";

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
  const root = yield* TestHost.mount(Tui, {
    watch,
    server: "http://127.0.0.1:1",
  });
  yield* TestHost.settle;
  return { inspector, root };
});

describe("Arona DevTools TUI", () => {
  it("follows the newest session and moves through the timeline", () =>
    Effect.runPromise(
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

        expect(initial?.session).toBe(session);
        expect(initial?.selected).toBeNull();
        expect(oldest?.selected).toBe(4);
        expect(newer?.selected).toBe(3);
        expect(back?.selected).toBe(4);
      }).pipe(Effect.provide(testLayer), Effect.scoped),
    ));

  it("pauses, moves through history, and drafts a dispatch", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { root } = yield* mount;
        yield* TestOpenTuiEvents.pressKey("p");
        yield* TestHost.settle;
        const paused = root.model();
        yield* TestOpenTuiEvents.pressKey("down");
        yield* TestHost.settle;
        const moved = root.model();
        yield* TestOpenTuiEvents.pressKey("p");
        yield* TestHost.settle;
        const resumed = root.model();
        yield* TestOpenTuiEvents.pressKey("d");
        yield* TestHost.settle;
        const opened = root.model();
        root.send(TuiMessage.SentDispatch());
        yield* TestHost.settle;
        const sent = root.model();
        yield* TestOpenTuiEvents.pressKey("escape");
        yield* TestHost.settle;
        const cancelled = root.model();

        expect(paused?.paused).toBe(true);
        expect(paused?.selected).toBe(4);
        expect(moved?.selected).toBe(3);
        expect(resumed?.paused).toBe(false);
        expect(opened?.dispatching).toBe(true);
        expect(opened?.dispatchInstance).toBe(1);
        expect(opened?.draft).toContain("abcd");
        expect(sent?.dispatching).toBe(false);
        expect(sent?.status).toContain("Could not reach");
        expect(cancelled?.dispatching).toBe(false);
      }).pipe(Effect.provide(testLayer), Effect.scoped),
    ));

  it("changes the filter and clears the session buffer", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { inspector, root } = yield* mount;
        yield* TestOpenTuiEvents.pressKey("f");
        yield* TestHost.settle;
        const filtered = root.model();
        yield* TestOpenTuiEvents.pressKey("c");
        yield* TestHost.settle;
        const cleared = root.model();

        expect(filtered?.filter).toBe("commands");
        expect(filtered?.selected).toBeNull();
        expect(cleared?.selected).toBeNull();
        expect(inspector.sessions()[0]?.entries().length).toBe(0);
      }).pipe(Effect.provide(testLayer), Effect.scoped),
    ));
});
