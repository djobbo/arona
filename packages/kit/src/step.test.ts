import { describe, expect, it } from "@effect/vitest";
import { commit } from "./step";

describe("kit update step", () => {
  it("returns the next model when there is nothing to emit", () => {
    const $ = {
      model: 1,
      set: () => {
        throw new Error("set must not run");
      },
    };
    expect(commit($, { model: 2, events: [] })).toBe(2);
  });

  it("sets the model and emits every event", () => {
    const emitted: Array<string> = [];
    const $ = {
      model: 1,
      set: (model: number) => ({
        emit: (...events: Array<string>) => {
          emitted.push(...events);
          return model;
        },
      }),
    };
    expect(commit($, { model: 2, events: ["a", "b"] })).toBe(2);
    expect(emitted).toEqual(["a", "b"]);
  });
});
