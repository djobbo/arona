import { DateTime, Duration, Effect, Exit, Ref, Schema } from "effect";
import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import {
  defaultRetryPolicy,
  isRateLimitedError,
  isRetryableError,
  retryAfterMillis,
  retryAfterMillisAt,
  retryDelay,
  retryTransient,
  type RetryPolicy,
} from "./retry";

const policy = (overrides: Partial<RetryPolicy> = {}): RetryPolicy => ({
  ...defaultRetryPolicy,
  baseDelay: Duration.millis(100),
  maxDelay: Duration.seconds(10),
  jitter: 0,
  factor: 2,
  maxAttempts: 4,
  ...overrides,
});

class ProviderError extends Schema.TaggedError<ProviderError, { readonly brand: unique symbol }>()(
  "ProviderError",
  { status: Schema.Int, message: Schema.String },
) {}

describe("retryDelay", () => {
  it("grows exponentially and stops at the policy ceiling", () => {
    expect(Duration.toMillis(retryDelay(policy(), 1))).toBe(100);
    expect(Duration.toMillis(retryDelay(policy(), 2))).toBe(200);
    expect(Duration.toMillis(retryDelay(policy(), 3))).toBe(400);
    expect(Duration.toMillis(retryDelay(policy({ maxDelay: Duration.millis(250) }), 4))).toBe(250);
  });

  it("keeps jitter inside the policy band for every attempt", () => {
    const jittered = policy({ jitter: 0.2, maxDelay: Duration.seconds(30) });
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 12 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (attempt, roll) => {
          const delay = Duration.toMillis(retryDelay(jittered, attempt, { random: () => roll }));
          const nominal = Math.min(100 * 2 ** (attempt - 1), Duration.toMillis(jittered.maxDelay));
          expect(delay).toBeGreaterThanOrEqual(nominal * 0.799);
          expect(delay).toBeLessThanOrEqual(nominal * 1.201);
        },
      ),
    );
  });

  it("honors a provider Retry-After verbatim instead of jittering it", () => {
    const delay = retryDelay(policy({ jitter: 0.9 }), 1, {
      retryAfter: 5_000,
      random: () => 0,
    });
    expect(Duration.toMillis(delay)).toBe(5_000);
  });
});

describe("retryAfterMillis", () => {
  it("reads Retry-After seconds and HTTP dates", () => {
    expect(retryAfterMillisAt({ headers: new Headers({ "retry-after": "3" }) }, 0)).toBe(3_000);

    const httpDate = "Sun, 06 Nov 1994 08:49:37 GMT";
    const parsed = DateTime.makeUnsafe(httpDate);
    expect(
      retryAfterMillisAt(
        { headers: new Headers({ "retry-after": httpDate }) },
        DateTime.toEpochMillis(parsed) - 4_000,
      ),
    ).toBe(4_000);
  });

  it("reads Discord reset headers and Slack retry fields", () => {
    const now = 1_000_000;
    expect(
      retryAfterMillisAt({ headers: { "x-ratelimit-reset": String((now + 2_000) / 1_000) } }, now),
    ).toBe(2_000);
    expect(retryAfterMillisAt({ "x-ratelimit-reset-after": 0.5 }, now)).toBe(500);
    expect(retryAfterMillisAt({ retryAfter: 2 }, now)).toBe(2_000);
    expect(retryAfterMillisAt({ retryAfterMs: 750 }, now)).toBe(750);
  });

  it("follows a wrapped cause so a provider delay survives an Arona error", () => {
    const wrapped = {
      code: "slack/client",
      message: "Slack chat.postMessage failed",
      cause: { code: "slack_webapi_rate_limited_error", retryAfter: 30 },
    };
    expect(retryAfterMillisAt(wrapped, 0)).toBe(30_000);
  });

  it("reads the delay at the current Clock time", () => {
    expect(Effect.runSync(retryAfterMillis({ headers: { "retry-after": "2" } }))).toBe(2_000);
  });

  it("returns undefined when there is no hint", () => {
    expect(retryAfterMillisAt(new Error("boom"), 0)).toBeUndefined();
    expect(retryAfterMillisAt("boom", 0)).toBeUndefined();
  });
});

describe("isRetryableError", () => {
  it("retries rate limits and transient server errors", () => {
    expect(isRetryableError({ status: 429 })).toBe(true);
    expect(isRetryableError({ status: 503 })).toBe(true);
    expect(isRetryableError({ code: "ECONNRESET" })).toBe(true);
    expect(isRetryableError({ ok: false, error: "ratelimited" })).toBe(true);
  });

  it("does not retry client errors or plain values", () => {
    expect(isRetryableError({ status: 400 })).toBe(false);
    expect(isRetryableError(new Error("invalid option"))).toBe(false);
    expect(isRetryableError("boom")).toBe(false);
  });

  it("follows a wrapped cause two levels down", () => {
    expect(isRetryableError({ status: 500, cause: { status: 422 } })).toBe(true);
    expect(isRetryableError({ message: "wrapped", cause: { code: "ETIMEDOUT" } })).toBe(true);
    expect(isRetryableError({ message: "wrapped", cause: { status: 400 } })).toBe(false);
  });
});

describe("isRateLimitedError", () => {
  it("retries only proof that the provider refused the request", () => {
    expect(isRateLimitedError({ status: 429 })).toBe(true);
    expect(isRateLimitedError({ ok: false, error: "ratelimited", retryAfter: 2 })).toBe(true);
    expect(isRateLimitedError({ code: "slack_webapi_rate_limited_error" })).toBe(true);
    expect(isRateLimitedError({ status: 503 })).toBe(false);
    expect(isRateLimitedError({ status: 500, headers: { "retry-after": "1" } })).toBe(false);
  });

  it("follows a wrapped cause", () => {
    expect(isRateLimitedError({ message: "wrapped", cause: { status: 429 } })).toBe(true);
  });
});

describe("retryTransient", () => {
  it("retries a transient failure until it succeeds", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const calls = yield* Ref.make(0);
        const result = yield* Effect.gen(function* () {
          const attempt = yield* Ref.updateAndGet(calls, (current) => current + 1);
          if (attempt < 3) {
            return yield* new ProviderError({ status: 503, message: "try later" });
          }
          return "ok";
        }).pipe(
          retryTransient({
            policy: policy({ baseDelay: Duration.millis(1) }),
            random: () => 0.5,
          }),
        );

        expect(result).toBe("ok");
        expect(yield* Ref.get(calls)).toBe(3);
      }),
    ));

  it("stops at the attempt budget and keeps the last failure", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const calls = yield* Ref.make(0);
        const exit = yield* Effect.gen(function* () {
          yield* Ref.update(calls, (current) => current + 1);
          return yield* new ProviderError({ status: 503, message: "still down" });
        }).pipe(
          retryTransient({
            policy: policy({ maxAttempts: 3, baseDelay: Duration.millis(1) }),
            random: () => 0.5,
          }),
          Effect.exit,
        );

        expect(Exit.isFailure(exit)).toBe(true);
        expect(yield* Ref.get(calls)).toBe(3);
      }),
    ));

  it("returns a permanent failure after one call", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const calls = yield* Ref.make(0);
        const exit = yield* Effect.gen(function* () {
          yield* Ref.update(calls, (current) => current + 1);
          return yield* new ProviderError({ status: 400, message: "bad request" });
        }).pipe(retryTransient({ policy: policy() }), Effect.exit);

        expect(Exit.isFailure(exit)).toBe(true);
        expect(yield* Ref.get(calls)).toBe(1);
      }),
    ));
});
