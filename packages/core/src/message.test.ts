import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { BotMessageRoot } from "./message";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const makeRoot = (unmountAfter?: number) => {
  let closes = 0;
  const target = {
    ready: Promise.resolve("message"),
    queue: () => {},
    close: () => {
      closes++;
    },
  };
  const root = new BotMessageRoot<string, string, never, never>({
    fiber: Effect.runFork(Effect.never),
    host: "test",
    target,
    ref: {},
    renderOptions: unmountAfter === undefined ? {} : { unmountAfter },
    client: undefined,
    interaction: async () => {},
    snapshot: Effect.succeed({}),
  });
  return { root, closeCount: () => closes };
};

describe("message root lifecycle", () => {
  it("clears unmountAfter when closed early", async () => {
    const { root, closeCount } = makeRoot(5);
    await Effect.runPromise(root.close());
    expect(root.closed).toBe(true);
    expect(closeCount()).toBe(1);
    await sleep(20);
    expect(closeCount()).toBe(1);
  });

  it("unmounts after the timer when left open", async () => {
    const { root, closeCount } = makeRoot(5);
    expect(root.closed).toBe(false);
    await sleep(20);
    expect(root.closed).toBe(true);
    expect(closeCount()).toBe(1);
  });

  it("runs close once for concurrent and repeated callers", async () => {
    const { root, closeCount } = makeRoot();
    await Promise.all([root.unmount(), root.unmount(), Effect.runPromise(root.close())]);
    await Effect.runPromise(root.close());
    expect(closeCount()).toBe(1);
    expect(root.closed).toBe(true);
  });
});
