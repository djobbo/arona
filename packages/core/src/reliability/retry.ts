import { Clock, DateTime, Duration, Effect, Option, Predicate, Schedule } from "effect";
import { dual } from "effect/Function";

/**
 * A finite retry budget with exponential backoff and jitter.
 *
 * Attempt numbers are one-based: attempt 1 is the first retry, not the first
 * call. A provider `Retry-After` replaces the computed delay so the retry never
 * arrives earlier than the server asked.
 */
export interface RetryPolicy {
  /** Total attempts, including the first call. Must be at least 1. */
  readonly maxAttempts: number;
  /** Delay before the first retry, before jitter. */
  readonly baseDelay: Duration.Duration;
  /** Upper bound for a locally computed delay. A provider delay is never capped. */
  readonly maxDelay: Duration.Duration;
  /** Exponential multiplier applied per attempt. */
  readonly factor: number;
  /** Fractional jitter, `0` disables it. `0.2` spreads a delay by +/-20%. */
  readonly jitter: number;
}

/** A conservative default for chat-provider REST calls. */
export const defaultRetryPolicy: RetryPolicy = {
  maxAttempts: 5,
  baseDelay: Duration.millis(250),
  maxDelay: Duration.seconds(30),
  factor: 2,
  jitter: 0.2,
};

/** HTTP statuses that are worth retrying when no provider hint is available. */
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/** Provider and socket error codes that describe a transient condition. */
const RETRYABLE_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET",
  "slack_webapi_rate_limited_error",
  "slack_webapi_request_timeout",
  "rate_limited",
  "ratelimited",
]);

const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  Predicate.isObject(value) ? value : undefined;

const stringCode = (record: Record<string, unknown>): string | undefined => {
  const code = record["code"];
  return Predicate.isString(code) ? code : undefined;
};

const numericStatus = (record: Record<string, unknown>): number | undefined => {
  for (const key of ["status", "statusCode", "status_code"]) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
};

const dateMillis = (value: string): number | undefined =>
  Option.getOrUndefined(Option.map(DateTime.make(value), DateTime.toEpochMillis));

const secondsToMillis = (value: unknown, nowMillis: number): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value * 1000;
  if (Predicate.isString(value)) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    const date = dateMillis(value);
    if (date !== undefined) return Math.max(0, date - nowMillis);
  }
  return undefined;
};

const millisValue = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

/** Header lookup that works for `Headers`, `Map`, and plain records. */
const headerOf = (source: unknown, name: string): unknown => {
  if (source instanceof Headers) return source.get(name) ?? undefined;
  if (source instanceof Map) return source.get(name) ?? source.get(name.toLowerCase());
  const record = recordOf(source);
  if (record === undefined) return undefined;
  return record[name] ?? record[name.toLowerCase()];
};

const retryAfterFromHeaders = (headers: unknown, nowMillis: number): number | undefined => {
  const direct = headerOf(headers, "retry-after");
  if (direct !== undefined) {
    const millis = secondsToMillis(direct, nowMillis);
    if (millis !== undefined) return millis;
  }
  const resetAfter = headerOf(headers, "x-ratelimit-reset-after");
  if (resetAfter !== undefined) {
    const millis = secondsToMillis(resetAfter, nowMillis);
    if (millis !== undefined) return millis;
  }
  const epoch = headerOf(headers, "x-ratelimit-reset");
  if (epoch !== undefined) {
    const seconds = typeof epoch === "number" ? epoch : Number(epoch);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000 - nowMillis);
  }
  return undefined;
};

/**
 * The delay a provider asked for, in milliseconds, when the error carries one.
 *
 * Understands `Retry-After` (seconds or HTTP date), Discord's
 * `X-RateLimit-Reset-After`/`X-RateLimit-Reset`, Slack's `retryAfter`
 * (seconds), and explicit `retryAfterMs`/`retry_after_ms` fields. Values are
 * read from headers and from the error record itself. Like the retry predicate,
 * it follows a nested `cause` so a provider error wrapped by an Arona tagged
 * error keeps its delay.
 */
export const retryAfterMillisAt = (
  error: unknown,
  nowMillis: number,
  depth = 0,
): number | undefined => {
  const record = recordOf(error);
  if (record === undefined) return undefined;

  const explicit = millisValue(record["retryAfterMs"]) ?? millisValue(record["retry_after_ms"]);
  if (explicit !== undefined) return explicit;

  const seconds =
    secondsToMillis(record["retryAfter"], nowMillis) ??
    secondsToMillis(record["retry_after"], nowMillis);
  if (seconds !== undefined) return seconds;

  const fromHeaders = retryAfterFromHeaders(
    record["headers"] ?? record["response"] ?? record,
    nowMillis,
  );
  if (fromHeaders !== undefined) return fromHeaders;

  const cause = record["cause"];
  return depth < 2 && cause !== undefined
    ? retryAfterMillisAt(cause, nowMillis, depth + 1)
    : undefined;
};

/** `retryAfterMillisAt` at the current `Clock` time. */
export const retryAfterMillis = (error: unknown): Effect.Effect<number | undefined> =>
  Clock.currentTimeMillis.pipe(Effect.map((now) => retryAfterMillisAt(error, now)));

const isRateLimitedCode = (code: string): boolean =>
  code === "ratelimited" ||
  code === "rate_limited" ||
  code === "slack_webapi_rate_limited_error" ||
  code.endsWith("/rate_limited") ||
  code.endsWith("-rate_limited");

const isRetryableRecord = (record: Record<string, unknown>): boolean => {
  const status = numericStatus(record);
  if (status !== undefined) return RETRYABLE_STATUS.has(status);

  // A coded error can state its own retry policy, for example a transport
  // failure that inspected the socket close reason.
  if (record["retryable"] === true) return true;

  const code = stringCode(record);
  if (code !== undefined && RETRYABLE_CODES.has(code)) return true;
  if (code !== undefined && isRateLimitedCode(code)) return true;
  // Arona's own boundary errors end in `/timeout` or `-timeout`.
  if (code !== undefined && (code.endsWith("/timeout") || code.endsWith("-timeout"))) return true;

  // Slack returns `{ ok: false, error: "ratelimited" }` without a status.
  if (record["ok"] === false && record["error"] === "ratelimited") return true;

  // Presence-only check: the value is not used for scheduling here.
  return retryAfterMillisAt(record, 0) !== undefined;
};

const isRateLimitedRecord = (record: Record<string, unknown>): boolean => {
  if (numericStatus(record) === 429) return true;
  const code = stringCode(record);
  if (code !== undefined && isRateLimitedCode(code)) return true;
  return record["ok"] === false && record["error"] === "ratelimited";
};

/**
 * Whether an error proves the provider did not accept the request, typically a
 * `429` or Slack's `ratelimited`. Safe to retry for non-idempotent calls such
 * as posting a new message, where a timeout could otherwise duplicate it.
 */
export const isRateLimitedError = (error: unknown, depth = 0): boolean => {
  const record = recordOf(error);
  if (record === undefined) return false;
  if (isRateLimitedRecord(record)) return true;
  const cause = record["cause"];
  return depth < 2 && cause !== undefined && isRateLimitedError(cause, depth + 1);
};

/**
 * Whether an error describes a condition a later attempt may survive.
 *
 * A `status` wins over a code, so a 400 with a retry-looking code is not
 * retried. Nested `cause` records are inspected two levels deep, which covers
 * provider errors wrapped in an Arona tagged error.
 */
export const isRetryableError = (error: unknown, depth = 0): boolean => {
  const record = recordOf(error);
  if (record === undefined) return false;
  if (isRetryableRecord(record)) return true;
  const cause = record["cause"];
  return depth < 2 && cause !== undefined && isRetryableError(cause, depth + 1);
};

/**
 * The delay before retry number `attempt` (one-based), in milliseconds.
 *
 * `random` returns `[0, 1)`. It is a parameter so tests and repeatable jobs can
 * make the jitter deterministic. A provider `retryAfter` is honored verbatim:
 * it is not jittered down, because that would retry before the quota resets.
 */
export const retryDelay = (
  policy: RetryPolicy,
  attempt: number,
  options: {
    readonly retryAfter?: number | undefined;
    readonly random?: () => number;
  } = {},
): Duration.Duration => {
  const retryAfter = options.retryAfter;
  if (retryAfter !== undefined) return Duration.millis(Math.max(0, retryAfter));

  const base = Duration.toMillis(policy.baseDelay) * policy.factor ** Math.max(0, attempt - 1);
  const capped = Math.min(base, Duration.toMillis(policy.maxDelay));
  const jitter = Math.min(Math.max(policy.jitter, 0), 1);
  const roll = (options.random ?? Math.random)();
  const spread = 1 + jitter * (roll * 2 - 1);
  return Duration.millis(Math.max(0, capped * spread));
};

/** A `Schedule` that feeds retry delays from the policy and the failed error. */
export const retrySchedule = (
  policy: RetryPolicy,
  random: () => number = Math.random,
): Schedule.Schedule<number, unknown, never, never> =>
  Schedule.recurs(Math.max(0, policy.maxAttempts - 1)).pipe(
    Schedule.modifyDelay((meta) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((now) =>
          retryDelay(policy, meta.attempt, {
            retryAfter: retryAfterMillisAt(meta.input, now),
            random,
          }),
        ),
      ),
    ),
  );

/** Options for `retryTransient`. */
export interface RetryTransientOptions<E> {
  readonly policy?: RetryPolicy | undefined;
  /** Defaults to `isRetryableError`, which reads status, code and retry hints. */
  readonly isRetryable?: ((error: E) => boolean) | undefined;
  /** Injectable jitter source, primarily for tests. */
  readonly random?: (() => number) | undefined;
}

/**
 * Retries an effect while its typed error looks transient, under one finite
 * budget. Non-retryable failures return immediately, so a validation error is
 * not turned into an outage.
 */
export const retryTransient: {
  <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    options?: RetryTransientOptions<E>,
  ): Effect.Effect<A, E, R>;
  <E>(
    options?: RetryTransientOptions<E>,
  ): <A, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
} = dual(
  2,
  <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    options: RetryTransientOptions<E> = {},
  ): Effect.Effect<A, E, R> =>
    Effect.retry(effect, {
      schedule: retrySchedule(options.policy ?? defaultRetryPolicy, options.random),
      while: options.isRetryable ?? ((error: E) => isRetryableError(error)),
    }),
);
