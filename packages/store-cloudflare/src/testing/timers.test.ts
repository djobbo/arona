import { make as makeD1, migrate, open } from "../d1";
import { make as makeKV } from "../kv";
import type { MessageSession, MessageSessionStoreShape, TimerRecord } from "@arona/core";
import { Effect, Option } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { MemoryKV, SqliteD1 } from "./fakes";

const session = (id: string): MessageSession => ({
  id,
  version: 0,
  status: "active",
  component: "Counter",
  build: "test",
  props: { message: "hello" },
  ephemeral: false,
  createdAt: 1,
  updatedAt: 1,
});

const ledger: ReadonlyArray<TimerRecord> = [
  { id: "tick", kind: "every", dueAt: 30_000, intervalMs: 10_000, message: { tag: "Tick" } },
  { id: "close", kind: "after", dueAt: 60_000, message: { tag: "Closed" } },
];

const roundTrip = (store: MessageSessionStoreShape) =>
  Effect.gen(function* () {
    yield* store.create(session("cloudflare"));
    yield* store.update("cloudflare", 0, (current) => ({ ...current, timers: ledger }));
    const stored = yield* store.get("cloudflare");
    expect(Option.getOrUndefined(stored)?.timers).toEqual(ledger);
  });

describe("@arona/store-cloudflare durable timers", () => {
  it.effect("persists the timer ledger on D1", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* open(new SqliteD1());
        yield* migrate(client);
        yield* roundTrip(makeD1(client));
      }),
    ),
  );

  it.effect("persists the timer ledger on KV", () => roundTrip(makeKV(new MemoryKV())));
});
