import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { BotMessageTarget } from "./target";

/** A target whose requests resolve on the microtask queue and can fail. */
class Recorder extends BotMessageTarget<number, number> {
  constructor() {
    super("test");
  }

  readonly attempts: number[] = [];
  readonly sent: number[] = [];
  failNext = 0;
  active = 0;
  maxActive = 0;

  protected async send(snapshot: number): Promise<number> {
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    this.attempts.push(snapshot);
    try {
      await Promise.resolve();
      if (this.failNext > 0) {
        this.failNext--;
        throw new Error("platform failure");
      }
      this.sent.push(snapshot);
      return snapshot;
    } finally {
      this.active--;
    }
  }

  protected fingerprint(snapshot: number): string {
    return String(snapshot);
  }

  resume(message: number, skipInitial = true): void {
    this.seed(message, { skipInitial });
  }
}

describe("message target machine", () => {
  it("never overlaps platform requests and never sends after close", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            value: fc.nat({ max: 8 }),
            fail: fc.boolean(),
            close: fc.boolean(),
          }),
          { maxLength: 40 },
        ),
        async (actions) => {
          const target = new Recorder();
          target.ready.catch(() => {});
          let closed = false;
          const queued = new Set<number>();

          for (const action of actions) {
            if (closed) break;
            if (action.fail) target.failNext++;
            target.queue(action.value);
            queued.add(action.value);
            await target.whenIdle();
            if (action.close) {
              target.close();
              closed = true;
            }
          }

          expect(target.maxActive).toBeLessThanOrEqual(1);
          for (const value of target.sent) expect(queued.has(value)).toBe(true);
          if (closed) {
            expect(target.state).toBe("closed");
            const before = target.sent.length;
            target.queue(999);
            await target.whenIdle();
            expect(target.sent.length).toBe(before);
          }
        },
      ),
      { numRuns: 100, endOnFailure: true },
    );
  });

  it("sends the newest snapshot and skips an unchanged one", async () => {
    const target = new Recorder();
    target.queue(1);
    await target.whenIdle();
    expect(await target.ready).toBe(1);
    expect(target.sent).toEqual([1]);

    target.queue(1);
    await target.whenIdle();
    expect(target.sent).toEqual([1]);

    target.queue(2);
    target.queue(3);
    await target.whenIdle();
    expect(target.sent.at(-1)).toBe(3);
  });

  it("retries an identical snapshot after a failed send", async () => {
    const target = new Recorder();
    target.queue(1);
    await target.whenIdle();
    expect(await target.ready).toBe(1);

    target.failNext = 1;
    target.queue(2);
    await target.whenIdle();
    expect(target.attempts.filter((value) => value === 2)).toHaveLength(1);
    expect(target.sent).toEqual([1]);

    // The old implementation advanced `lastSent` before the request, so this
    // retry was silently skipped and the message stayed stale forever.
    target.queue(2);
    await target.whenIdle();
    expect(target.attempts.filter((value) => value === 2)).toHaveLength(2);
    expect(target.sent).toEqual([1, 2]);
  });

  it("rejects ready when closed before the first message", async () => {
    const target = new Recorder();
    target.close();
    await expect(target.ready).rejects.toThrow("closed before");
    expect(target.state).toBe("closed");
  });

  it("drops the restored state on resume without sending it again", async () => {
    const target = new Recorder();
    target.resume(41);
    target.queue(41);
    await target.whenIdle();
    expect(target.sent).toEqual([]);
    expect(await target.ready).toBe(41);

    target.queue(42);
    await target.whenIdle();
    expect(target.sent).toEqual([42]);
  });

  it("is idempotent when closed twice", () => {
    const target = new Recorder();
    target.ready.catch(() => {});
    target.close();
    target.close();
    expect(target.state).toBe("closed");
  });
});
