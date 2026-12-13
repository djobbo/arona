import { Clock, Context, Effect, Exit, Layer, Match, Option, Schema } from "effect";
import { InspectorStore, type InspectorStoreError } from "./store";

/** How loudly an alert should be delivered. */
export const AlertSeverity = Schema.Literals(["warning", "critical"]);
export type AlertSeverity = typeof AlertSeverity.Type;

/** Fires when the error share of handled work exceeds a threshold. */
export interface ErrorRateAlertRule {
  readonly kind: "error-rate";
  readonly id: string;
  /** Errors divided by interactions, commands and errors in the window. */
  readonly threshold: number;
  /** Lookback window. Defaults to five minutes. */
  readonly windowMs?: number | undefined;
  /** Do not evaluate until this many handled events are present. Defaults to 20. */
  readonly minSamples?: number | undefined;
  readonly severity?: AlertSeverity | undefined;
}

/** Fires when a latency percentile exceeds a threshold. */
export interface LatencyAlertRule {
  readonly kind: "latency";
  readonly id: string;
  readonly percentile: "p50" | "p95";
  readonly thresholdMs: number;
  readonly windowMs?: number | undefined;
  readonly minSamples?: number | undefined;
  readonly severity?: AlertSeverity | undefined;
}

/** Fires when sessions have had no activity for longer than the threshold. */
export interface StaleSessionAlertRule {
  readonly kind: "stale-session";
  readonly id: string;
  /** A session is stale when its last event is at least this old. */
  readonly staleAfterMs: number;
  /** Lookback used to find recently active sessions. Defaults to 24 hours. */
  readonly windowMs?: number | undefined;
  /** Minimum stale sessions before an alert fires. Defaults to 1. */
  readonly minSessions?: number | undefined;
  readonly severity?: AlertSeverity | undefined;
}

/** A rule the evaluator can run. */
export type AlertRule = ErrorRateAlertRule | LatencyAlertRule | StaleSessionAlertRule;

/** One fired alert. */
export interface Alert {
  readonly id: string;
  readonly ruleId: string;
  readonly kind: AlertRule["kind"];
  readonly severity: AlertSeverity;
  readonly message: string;
  readonly value: number;
  readonly threshold: number;
  readonly sampleSize: number;
  readonly timestamp: number;
}

/** Options shared by every evaluation. */
export interface AlertEvaluationOptions {
  /** Override the clock, usually in tests. */
  readonly now?: number | undefined;
}

const DEFAULT_WINDOW_MS = 5 * 60 * 1_000;
const DEFAULT_MIN_SAMPLES = 20;
const STALE_SESSION_WINDOW_MS = 24 * 60 * 60 * 1_000;
const STALE_SESSION_SCAN_LIMIT = 500;

const alertId = (rule: AlertRule, now: number): string => `${rule.id}:${rule.kind}:${now}`;

const buildAlert = (
  rule: AlertRule,
  now: number,
  value: number,
  threshold: number,
  sampleSize: number,
  message: string,
): Alert => ({
  id: alertId(rule, now),
  ruleId: rule.id,
  kind: rule.kind,
  severity: rule.severity ?? "warning",
  message,
  value,
  threshold,
  sampleSize,
  timestamp: now,
});

const errorRateAlert = (
  rule: ErrorRateAlertRule,
  now: number,
): Effect.Effect<Option.Option<Alert>, InspectorStoreError, InspectorStore> =>
  Effect.gen(function* () {
    const store = yield* InspectorStore;
    const windowMs = rule.windowMs ?? DEFAULT_WINDOW_MS;
    const minSamples = rule.minSamples ?? DEFAULT_MIN_SAMPLES;
    const stats = yield* store.stats({ since: now - windowMs, until: now });
    const handled = stats.byKind.interaction + stats.byKind.command + stats.byKind.error;
    if (handled === 0 || handled < minSamples) return Option.none();
    const rate = stats.errors / handled;
    if (rate < rule.threshold) return Option.none();
    return Option.some(
      buildAlert(
        rule,
        now,
        rate,
        rule.threshold,
        handled,
        `Error rate ${(rate * 100).toFixed(1)}% is above ${(rule.threshold * 100).toFixed(1)}%`,
      ),
    );
  });

const latencyAlert = (
  rule: LatencyAlertRule,
  now: number,
): Effect.Effect<Option.Option<Alert>, InspectorStoreError, InspectorStore> =>
  Effect.gen(function* () {
    const store = yield* InspectorStore;
    const windowMs = rule.windowMs ?? DEFAULT_WINDOW_MS;
    const minSamples = rule.minSamples ?? DEFAULT_MIN_SAMPLES;
    const summary = yield* store.latency({ since: now - windowMs, until: now });
    if (summary.count < minSamples) return Option.none();
    const value = rule.percentile === "p50" ? summary.p50 : summary.p95;
    if (value === undefined || value < rule.thresholdMs) return Option.none();
    return Option.some(
      buildAlert(
        rule,
        now,
        value,
        rule.thresholdMs,
        summary.count,
        `${rule.percentile.toUpperCase()} ${value.toFixed(1)}ms is above ${rule.thresholdMs.toFixed(1)}ms`,
      ),
    );
  });

const staleSessionAlert = (
  rule: StaleSessionAlertRule,
  now: number,
): Effect.Effect<Option.Option<Alert>, InspectorStoreError, InspectorStore> =>
  Effect.gen(function* () {
    const store = yield* InspectorStore;
    const windowMs = rule.windowMs ?? STALE_SESSION_WINDOW_MS;
    const minSessions = rule.minSessions ?? 1;
    const page = yield* store.sessions({
      since: now - windowMs,
      until: now,
      order: "oldest",
      limit: STALE_SESSION_SCAN_LIMIT,
    });
    const stale = page.items.filter((session) => now - session.lastEventAt >= rule.staleAfterMs);
    if (stale.length < minSessions) return Option.none();
    return Option.some(
      buildAlert(
        rule,
        now,
        stale.length,
        minSessions,
        page.total,
        `${stale.length} session${stale.length === 1 ? "" : "s"} without activity for ${Math.round(rule.staleAfterMs / 1_000)}s`,
      ),
    );
  });

const evaluateRule = (
  rule: AlertRule,
  now: number,
): Effect.Effect<Option.Option<Alert>, InspectorStoreError, InspectorStore> =>
  Match.value(rule).pipe(
    Match.discriminator("kind")("error-rate", (value) => errorRateAlert(value, now)),
    Match.discriminator("kind")("latency", (value) => latencyAlert(value, now)),
    Match.discriminator("kind")("stale-session", (value) => staleSessionAlert(value, now)),
    Match.exhaustive,
  );

/**
 * Evaluates every rule against the inspector store and returns fired alerts.
 *
 * Evaluation is read-only and runs rules sequentially so a slow store query
 * cannot stampede a production database in a future durable implementation.
 */
export const evaluateRules = (
  rules: ReadonlyArray<AlertRule>,
  options: AlertEvaluationOptions = {},
): Effect.Effect<ReadonlyArray<Alert>, InspectorStoreError, InspectorStore> =>
  Effect.gen(function* () {
    const now = options.now ?? (yield* Clock.currentTimeMillis);
    const results = yield* Effect.forEach(rules, (rule) => evaluateRule(rule, now));
    const alerts: Array<Alert> = [];
    for (const result of results) {
      const alert = Option.getOrUndefined(result);
      if (alert !== undefined) alerts.push(alert);
    }
    return alerts;
  });

/** A notifier could not deliver an alert. */
export class NotifierError extends Schema.TaggedError<
  NotifierError,
  { readonly brand: unique symbol }
>()("NotifierError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

/** The service shape a notifier implements. */
export interface NotifierShape {
  notify(alert: Alert): Effect.Effect<void, NotifierError>;
}

/** The pluggable alert delivery service. */
export class Notifier extends Context.Service<Notifier, NotifierShape>()(
  "@arona/inspector/Notifier",
) {}

/** A notifier that drops every alert. */
export const noopNotifier: NotifierShape = {
  notify: () => Effect.void,
};

/** Provides {@link noopNotifier}. */
export const notifierLayerNoop: Layer.Layer<Notifier> = Layer.succeed(Notifier, noopNotifier);

/** Wraps one delivery callback as a notifier service. */
export const makeNotifier = (
  notify: (alert: Alert) => Effect.Effect<void, NotifierError>,
): NotifierShape => ({ notify });

/** Delivery counts; a failing notifier never fails the alert run. */
export interface DeliveryResult {
  readonly delivered: number;
  readonly failed: number;
}

/** Delivers alerts through the current notifier, counting failures. */
export const deliver = (
  alerts: ReadonlyArray<Alert>,
): Effect.Effect<DeliveryResult, never, Notifier> =>
  Effect.gen(function* () {
    const notifier = yield* Notifier;
    const exits = yield* Effect.forEach(alerts, (alert) =>
      notifier.notify(alert).pipe(Effect.exit),
    );
    const failed = exits.filter(Exit.isFailure).length;
    return { delivered: exits.length - failed, failed };
  });

/** Evaluates rules and delivers every fired alert. */
export const evaluateAndNotify = (
  rules: ReadonlyArray<AlertRule>,
  options: AlertEvaluationOptions = {},
): Effect.Effect<DeliveryResult, InspectorStoreError, InspectorStore | Notifier> =>
  Effect.flatMap(evaluateRules(rules, options), deliver);
