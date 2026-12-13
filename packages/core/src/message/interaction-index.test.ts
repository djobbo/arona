import { describe, expect, it, vi } from "@effect/vitest";
import { InteractionIndex } from "./interaction-index";

describe("InteractionIndex", () => {
  it("replaces the table and publishes ids once", () => {
    const index = new InteractionIndex<string>();
    const listener = vi.fn();
    index.setListener(listener);
    expect(listener).toHaveBeenLastCalledWith([]);

    index.replace([
      ["a", "node-a"],
      ["b", "node-b"],
    ]);
    expect(listener).toHaveBeenLastCalledWith(["a", "b"]);
    expect(index.handles("a")).toBe(true);
    expect(index.get("b")).toBe("node-b");
  });

  it("drops ids that are not in the new table", () => {
    const index = new InteractionIndex<string>();
    index.replace([["a", "node-a"]]);
    index.replace([["b", "node-b"]]);

    expect(index.handles("a")).toBe(false);
    expect(index.ids()).toEqual(["b"]);
  });

  it("stops publishing when the listener is cleared", () => {
    const index = new InteractionIndex<string>();
    const listener = vi.fn();
    index.setListener(listener);
    index.clearListener();
    index.replace([["a", "node-a"]]);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
