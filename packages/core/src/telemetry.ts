import {
  Cause,
  Config,
  Match,
  Duration,
  Effect,
  Exit,
  Layer,
  Metric,
  Option,
  Tracer,
} from "effect";
import { FetchHttpClient } from "effect/http";
import type { HttpClient } from "effect/http";
import {
  OtlpExporter,
  OtlpLogger,
  OtlpMetrics,
  OtlpSerialization,
  OtlpTracer,
} from "effect/observability";

/**
 * Low-cardinality span names used by Arona's renderers and integrations.
 *
 * Add attributes such as `messaging.system` or `arona.platform` instead of
 * creating platform-specific span names.
 */
export const TelemetrySpans = {
  messageMount: "arona.message.mount",
  messageSend: "arona.message.send",
  messageClose: "arona.message.close",
  messageInteraction: "arona.message.interaction",
  interaction: "arona.interaction",
  command: "arona.command",
  commandsReload: "arona.commands.reload",
  clientLogin: "arona.client.login",
  clientStart: "arona.client.start",
  slackEvent: "arona.slack.event",
} as const;

/** Metric names emitted by Arona's core and integrations. */
export const TelemetryMetrics = {
  operations: "arona.operations",
  operationDuration: "arona.operation.duration",
  operationErrors: "arona.operation.errors",
  messagesMounted: "arona.messages.mounted",
  messagesSent: "arona.messages.sent",
  messagesClosed: "arona.messages.closed",
  messageErrors: "arona.messages.errors",
  interactions: "arona.interactions",
  commandsExecuted: "arona.commands.executed",
  commandsReloaded: "arona.commands.reloaded",
  commandErrors: "arona.commands.errors",
} as const;

const asTelemetryLayer = (layer: unknown): TelemetryLayer => {
  if (typeof layer !== "object" || layer === null) {
    throw new Error("Invalid telemetry layer");
  }
  return layer as TelemetryLayer;
};

type ExportLayer = Layer.Layer<
  any,
  never,
  HttpClient.HttpClient | OtlpSerialization.OtlpSerialization
>;

const asExportLayer = (layer: unknown): ExportLayer => {
  if (typeof layer !== "object" || layer === null) {
    throw new Error("Invalid exporter layer");
  }
  return layer as ExportLayer;
};

export interface TelemetrySpanOptions {
  readonly attributes?: Readonly<Record<string, unknown>> | undefined;
  readonly kind?: Tracer.SpanKind | undefined;
}

/** Configuration for the built-in OTLP exporters. */
export interface TelemetryConfig {
  /**
   * Set to `false` to disable every exporter. Defaults to `true` when an
   * endpoint or console tracing is configured.
   */
  readonly enabled?: boolean | undefined;
  /** OTLP/HTTP base endpoint, for example `http://localhost:4318`. */
  readonly endpoint?: string | undefined;
  /**
   * Write finished spans to the console instead of exporting them over OTLP.
   *
   * Console spans still keep Effect's trace context, so nested Arona spans are
   * indented and printed when they end. Metrics and logs keep using the OTLP
   * endpoint when one is configured.
   */
  readonly console?: boolean | undefined;
  /** Per-signal endpoint overrides. */
  readonly tracesEndpoint?: string | undefined;
  readonly metricsEndpoint?: string | undefined;
  readonly logsEndpoint?: string | undefined;
  readonly serviceName?: string | undefined;
  readonly serviceVersion?: string | undefined;
  readonly attributes?: Readonly<Record<string, unknown>> | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Enable traces. Defaults to `true`. */
  readonly traces?: boolean | undefined;
  /** Enable metrics. Defaults to `true`. */
  readonly metrics?: boolean | undefined;
  /** Enable Effect logs. Defaults to `true`. */
  readonly logs?: boolean | undefined;
  readonly compression?: "gzip" | "none" | undefined;
  readonly tracerExportInterval?: number | undefined;
  readonly metricExportInterval?: number | undefined;
  readonly loggerExportInterval?: number | undefined;
  readonly maxBatchSize?: number | undefined;
  readonly maxQueueSize?: number | undefined;
  readonly onDrop?: ((count: number) => void) | undefined;
  readonly shutdownTimeout?: number | undefined;
}

/** The services a telemetry layer can provide. */
export type TelemetryLayer = Layer.Layer<Tracer.Tracer | OtlpExporter.Flusher, never, never>;

const metricDescriptions: Readonly<Record<string, string>> = {
  [TelemetryMetrics.operations]: "Completed traced operations",
  [TelemetryMetrics.operationDuration]: "Trace operation duration in milliseconds",
  [TelemetryMetrics.operationErrors]: "Failed traced operations",
  [TelemetryMetrics.messagesMounted]: "Messages mounted by a renderer",
  [TelemetryMetrics.messagesSent]: "Messages created or edited on a platform",
  [TelemetryMetrics.messagesClosed]: "Messages closed by their root",
  [TelemetryMetrics.messageErrors]: "Message sends that failed",
  [TelemetryMetrics.interactions]: "Platform interactions routed to a handler",
  [TelemetryMetrics.commandsExecuted]: "Slash commands executed",
  [TelemetryMetrics.commandsReloaded]: "Successful application command reloads",
  [TelemetryMetrics.commandErrors]: "Failed command executions",
};

const durationBoundaries = Metric.exponentialBoundaries({ start: 1, factor: 2, count: 14 });

const stringifyAttribute = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return value.toString();
  }
  return JSON.stringify(value) ?? "unknown";
};

const cleanAttributes = (
  attributes: Readonly<Record<string, unknown>> | undefined,
): Record<string, string> => {
  if (!attributes) return {};
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null) continue;
    cleaned[key] = stringifyAttribute(value);
  }
  return cleaned;
};

const counterMetric = (name: string, attributes: Readonly<Record<string, unknown>> | undefined) =>
  Metric.counter(name, {
    ...(metricDescriptions[name] === undefined ? {} : { description: metricDescriptions[name] }),
    attributes: cleanAttributes(attributes),
    incremental: true,
  });

const histogramMetric = (name: string, attributes: Readonly<Record<string, unknown>> | undefined) =>
  Metric.histogram(name, {
    ...(metricDescriptions[name] === undefined ? {} : { description: metricDescriptions[name] }),
    attributes: cleanAttributes(attributes),
    boundaries: durationBoundaries,
  });

/** Records one operation's duration and outcome. */
export const recordOperation = (
  exit: Exit.Exit<unknown, unknown>,
  name: string,
  attributes: Readonly<Record<string, unknown>>,
  durationMs: number,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const metricAttributes = { "arona.operation": name, ...attributes };
    yield* Metric.update(
      histogramMetric(TelemetryMetrics.operationDuration, metricAttributes),
      durationMs,
    );
    if (Exit.isSuccess(exit)) {
      yield* Metric.update(counterMetric(TelemetryMetrics.operations, metricAttributes), 1);
      return;
    }

    const errorType = describeError(Cause.squash(exit.cause));
    yield* Effect.annotateCurrentSpan({ "error.type": errorType });
    yield* Metric.update(
      counterMetric(TelemetryMetrics.operationErrors, {
        ...metricAttributes,
        "error.type": errorType,
      }),
      1,
    );
  });

/**
 * Traces an Effect, records its duration and outcome, and preserves its error
 * channel. This is the Effect-native replacement for the old telemetry handle.
 */
export const withSpan = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  name: string,
  options: TelemetrySpanOptions = {},
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    const attributes = cleanAttributes(options.attributes);
    return Effect.timed(
      Effect.exit(
        effect.pipe(
          Effect.withSpan(name, {
            attributes,
            kind: options.kind ?? "internal",
          }),
        ),
      ),
    ).pipe(
      Effect.flatMap(([duration, exit]) =>
        recordOperation(exit, name, attributes, Duration.toMillis(duration)).pipe(
          Effect.andThen(
            Exit.isFailure(exit) ? Effect.failCause(exit.cause) : Effect.succeed(exit.value),
          ),
        ),
      ),
    );
  });

/** Records a counter metric. */
export const count = (
  name: string,
  value = 1,
  attributes?: Readonly<Record<string, unknown>>,
): Effect.Effect<void> => Metric.update(counterMetric(name, attributes), value);

/** Records a histogram value. */
export const histogram = (
  name: string,
  value: number,
  attributes?: Readonly<Record<string, unknown>>,
): Effect.Effect<void> => Metric.update(histogramMetric(name, attributes), value);

/** A descriptive name for an unknown error, used as a metric attribute. */
export const describeError = (error: unknown): string =>
  error instanceof Error ? error.name : typeof error;

const truthyValues = new Set(["1", "true", "yes", "on"]);
const falsyValues = new Set(["0", "false", "no", "off"]);

const readBoolean = (value: string | undefined): boolean | undefined => {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (truthyValues.has(normalized)) return true;
  if (falsyValues.has(normalized)) return false;
  return undefined;
};

const parseHeaders = (value: string | undefined): Record<string, string> | undefined => {
  if (!value) return undefined;
  const headers: Record<string, string> = {};
  for (const entry of value.split(",")) {
    const index = entry.indexOf("=");
    if (index <= 0) continue;
    const key = entry.slice(0, index).trim();
    const rawValue = entry.slice(index + 1).trim();
    try {
      headers[key] = decodeURIComponent(rawValue);
    } catch {
      headers[key] = rawValue;
    }
  }
  return Object.keys(headers).length === 0 ? undefined : headers;
};

const parseMilliseconds = (value: string | undefined): number | undefined => {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const exporterList = (value: string | undefined): ReadonlyArray<string> | undefined =>
  value?.split(",").map((entry) => entry.trim().toLowerCase());

const signalEnabled = (
  value: string | undefined,
  explicit: string | undefined,
  accepted: ReadonlyArray<string> = ["otlp"],
): boolean => {
  const explicitFlag = readBoolean(explicit);
  if (explicitFlag !== undefined) return explicitFlag;
  const exporters = exporterList(value);
  if (exporters === undefined) return true;
  return exporters.some((exporter) => accepted.includes(exporter));
};

const trimEndpoint = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(/\/+$/, "");
};

const optionalEnv = (name: string) => Config.option(Config.String(name));

const processEnvConfig = Config.all({
  OTEL_EXPORTER_OTLP_ENDPOINT: optionalEnv("OTEL_EXPORTER_OTLP_ENDPOINT"),
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: optionalEnv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"),
  OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: optionalEnv("OTEL_EXPORTER_OTLP_METRICS_ENDPOINT"),
  OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: optionalEnv("OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"),
  ARONA_TELEMETRY: optionalEnv("ARONA_TELEMETRY"),
  OTEL_SDK_DISABLED: optionalEnv("OTEL_SDK_DISABLED"),
  ARONA_TELEMETRY_CONSOLE: optionalEnv("ARONA_TELEMETRY_CONSOLE"),
  OTEL_TRACES_EXPORTER: optionalEnv("OTEL_TRACES_EXPORTER"),
  OTEL_SERVICE_NAME: optionalEnv("OTEL_SERVICE_NAME"),
  ARONA_SERVICE_NAME: optionalEnv("ARONA_SERVICE_NAME"),
  OTEL_SERVICE_VERSION: optionalEnv("OTEL_SERVICE_VERSION"),
  OTEL_EXPORTER_OTLP_HEADERS: optionalEnv("OTEL_EXPORTER_OTLP_HEADERS"),
  OTEL_RESOURCE_ATTRIBUTES: optionalEnv("OTEL_RESOURCE_ATTRIBUTES"),
  ARONA_TELEMETRY_TRACES: optionalEnv("ARONA_TELEMETRY_TRACES"),
  OTEL_METRICS_EXPORTER: optionalEnv("OTEL_METRICS_EXPORTER"),
  ARONA_TELEMETRY_METRICS: optionalEnv("ARONA_TELEMETRY_METRICS"),
  OTEL_LOGS_EXPORTER: optionalEnv("OTEL_LOGS_EXPORTER"),
  ARONA_TELEMETRY_LOGS: optionalEnv("ARONA_TELEMETRY_LOGS"),
  OTEL_EXPORTER_OTLP_COMPRESSION: optionalEnv("OTEL_EXPORTER_OTLP_COMPRESSION"),
  OTEL_BSP_SCHEDULE_DELAY: optionalEnv("OTEL_BSP_SCHEDULE_DELAY"),
  OTEL_METRIC_EXPORT_INTERVAL: optionalEnv("OTEL_METRIC_EXPORT_INTERVAL"),
});

/** Reads the OTLP environment as a plain record, inside Effect. */
export const envFromProcess: Effect.Effect<Readonly<Record<string, string | undefined>>> =
  processEnvConfig.pipe(
    Effect.map((values) => {
      const out: Record<string, string | undefined> = {};
      for (const [key, value] of Object.entries(values)) {
        if (Option.isSome(value)) out[key] = value.value;
      }
      return out;
    }),
    Effect.orDie,
  );

/**
 * Reads OTLP configuration from environment variables.
 *
 * Telemetry is enabled when `OTEL_EXPORTER_OTLP_ENDPOINT` (or a per-signal
 * endpoint) is present, or when console tracing is enabled.
 * `OTEL_SDK_DISABLED=true` and `ARONA_TELEMETRY=0` disable every exporter.
 *
 * Set `ARONA_TELEMETRY_CONSOLE=true` (or `OTEL_TRACES_EXPORTER=console`) to
 * print finished spans to the console instead of exporting them over OTLP.
 */
export const configFromEnv = (
  env: Readonly<Record<string, string | undefined>>,
): TelemetryConfig => {
  const endpoint = trimEndpoint(env.OTEL_EXPORTER_OTLP_ENDPOINT);
  const tracesEndpoint = trimEndpoint(env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT);
  const metricsEndpoint = trimEndpoint(env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT);
  const logsEndpoint = trimEndpoint(env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT);
  const explicitlyEnabled = readBoolean(env.ARONA_TELEMETRY);
  const sdkDisabled = readBoolean(env.OTEL_SDK_DISABLED) === true;
  const hasEndpoint = Boolean(endpoint ?? tracesEndpoint ?? metricsEndpoint ?? logsEndpoint);
  const consoleEnabled =
    readBoolean(env.ARONA_TELEMETRY_CONSOLE) === true ||
    exporterList(env.OTEL_TRACES_EXPORTER)?.includes("console") === true;
  const enabled = !sdkDisabled && (explicitlyEnabled ?? (hasEndpoint || consoleEnabled));
  const attributes = parseHeaders(env.OTEL_RESOURCE_ATTRIBUTES);

  return {
    enabled,
    console: consoleEnabled,
    ...(endpoint === undefined ? {} : { endpoint }),
    ...(tracesEndpoint === undefined ? {} : { tracesEndpoint }),
    ...(metricsEndpoint === undefined ? {} : { metricsEndpoint }),
    ...(logsEndpoint === undefined ? {} : { logsEndpoint }),
    serviceName: env.OTEL_SERVICE_NAME ?? env.ARONA_SERVICE_NAME ?? "arona",
    ...(env.OTEL_SERVICE_VERSION === undefined ? {} : { serviceVersion: env.OTEL_SERVICE_VERSION }),
    ...(attributes === undefined ? {} : { attributes }),
    ...(parseHeaders(env.OTEL_EXPORTER_OTLP_HEADERS) === undefined
      ? {}
      : { headers: parseHeaders(env.OTEL_EXPORTER_OTLP_HEADERS) }),
    traces: signalEnabled(env.OTEL_TRACES_EXPORTER, env.ARONA_TELEMETRY_TRACES, [
      "otlp",
      "console",
    ]),
    metrics: signalEnabled(env.OTEL_METRICS_EXPORTER, env.ARONA_TELEMETRY_METRICS),
    logs: signalEnabled(env.OTEL_LOGS_EXPORTER, env.ARONA_TELEMETRY_LOGS),
    compression: env.OTEL_EXPORTER_OTLP_COMPRESSION === "gzip" ? "gzip" : "none",
    ...(parseMilliseconds(env.OTEL_BSP_SCHEDULE_DELAY) === undefined
      ? {}
      : { tracerExportInterval: parseMilliseconds(env.OTEL_BSP_SCHEDULE_DELAY) }),
    ...(parseMilliseconds(env.OTEL_METRIC_EXPORT_INTERVAL) === undefined
      ? {}
      : { metricExportInterval: parseMilliseconds(env.OTEL_METRIC_EXPORT_INTERVAL) }),
  };
};

const spanDepth = (span: Tracer.NativeSpan): number => {
  let depth = 0;
  let parent: Tracer.AnySpan | undefined = Option.getOrUndefined(span.parent);
  while (parent) {
    depth++;
    parent = Match.value(parent).pipe(
      Match.tag("Span", (span) => Option.getOrUndefined(span.parent)),
      Match.orElse(() => undefined),
    );
  }
  return depth;
};

const formatConsoleSpan = (span: Tracer.NativeSpan): string =>
  Match.value(span.status).pipe(
    Match.tag("Ended", (status) => {
      const durationMs = Number(status.endTime - status.startTime) / 1e6;
      const attributes = [...span.attributes]
        .map(([key, value]) => `${key}=${stringifyAttribute(value)}`)
        .join(" ");
      const marker = Exit.isSuccess(status.exit) ? "✔" : "✖";

      return [
        "  ".repeat(spanDepth(span)),
        marker,
        " ",
        span.name,
        " ",
        durationMs.toFixed(1),
        "ms",
        attributes.length > 0 ? ` · ${attributes}` : "",
      ].join("");
    }),
    Match.orElse(() => span.name),
  );

class ConsoleSpan extends Tracer.NativeSpan {
  override end(endTime: bigint, exit: Exit.Exit<unknown, unknown>): void {
    super.end(endTime, exit);
    console.log(formatConsoleSpan(this));
  }
}

/**
 * A tracer Layer that prints finished spans to the console.
 *
 * Spans are indented by nesting depth and include duration and attributes.
 */
export const consoleTracerLayer = Layer.effect(
  Tracer.Tracer,
  Effect.succeed(
    Tracer.make({
      span: (options) => new ConsoleSpan(options),
    }),
  ),
) as Layer.Layer<Tracer.Tracer>;

/** The default OTLP/HTTP collector endpoint, used when telemetry is explicitly enabled. */
export const defaultEndpoint = "http://localhost:4318";

const endpointFor = (
  config: TelemetryConfig,
  signal: "traces" | "metrics" | "logs",
): string | undefined => {
  const override =
    signal === "traces"
      ? config.tracesEndpoint
      : signal === "metrics"
        ? config.metricsEndpoint
        : config.logsEndpoint;
  if (override) return override;
  const base =
    config.endpoint ??
    (config.enabled === true && config.console !== true ? defaultEndpoint : undefined);
  return base ? `${base.replace(/\/+$/, "")}/v1/${signal}` : undefined;
};

/**
 * Builds an OTLP observability Layer using Effect's built-in exporters.
 *
 * Provide the result at the root of your application runtime. Arona itself
 * only uses native `Effect.withSpan` and `Metric` operations.
 */
const resourceFromConfig = (config: TelemetryConfig) => ({
  ...(config.serviceName === undefined ? {} : { serviceName: config.serviceName }),
  ...(config.serviceVersion === undefined ? {} : { serviceVersion: config.serviceVersion }),
  ...(config.attributes === undefined ? {} : { attributes: { ...config.attributes } }),
});

const sharedFromConfig = (config: TelemetryConfig) => ({
  resource: resourceFromConfig(config),
  ...(config.headers === undefined ? {} : { headers: config.headers }),
  ...(config.compression === undefined ? {} : { compression: config.compression }),
  ...(config.shutdownTimeout === undefined ? {} : { shutdownTimeout: config.shutdownTimeout }),
});

const batchingOptions = (config: TelemetryConfig) => ({
  ...(config.maxBatchSize === undefined ? {} : { maxBatchSize: config.maxBatchSize }),
  ...(config.maxQueueSize === undefined ? {} : { maxQueueSize: config.maxQueueSize }),
  ...(config.onDrop === undefined ? {} : { onDrop: config.onDrop }),
});

const traceExporter = (
  config: TelemetryConfig,
  shared: ReturnType<typeof sharedFromConfig>,
): ExportLayer | undefined => {
  if (config.traces === false) return undefined;
  if (config.console === true) return asExportLayer(consoleTracerLayer);
  const url = endpointFor(config, "traces");
  if (url === undefined) return undefined;
  return OtlpTracer.layer({
    url,
    ...shared,
    ...(config.tracerExportInterval === undefined
      ? {}
      : { exportInterval: config.tracerExportInterval }),
    ...batchingOptions(config),
  });
};

const metricsExporter = (
  config: TelemetryConfig,
  shared: ReturnType<typeof sharedFromConfig>,
): ExportLayer | undefined => {
  if (config.metrics === false) return undefined;
  const url = endpointFor(config, "metrics");
  if (url === undefined) return undefined;
  return OtlpMetrics.layer({
    url,
    ...shared,
    ...(config.metricExportInterval === undefined
      ? {}
      : { exportInterval: config.metricExportInterval }),
  });
};

const logsExporter = (
  config: TelemetryConfig,
  shared: ReturnType<typeof sharedFromConfig>,
): ExportLayer | undefined => {
  if (config.logs === false) return undefined;
  const url = endpointFor(config, "logs");
  if (url === undefined) return undefined;
  return OtlpLogger.layer({
    url,
    ...shared,
    ...(config.loggerExportInterval === undefined
      ? {}
      : { exportInterval: config.loggerExportInterval }),
    ...batchingOptions(config),
  });
};

export const layer = (config: TelemetryConfig): TelemetryLayer => {
  const hasEndpoint =
    config.endpoint !== undefined ||
    config.tracesEndpoint !== undefined ||
    config.metricsEndpoint !== undefined ||
    config.logsEndpoint !== undefined;
  const enabled = config.enabled ?? (config.console === true || hasEndpoint);
  if (!enabled) return Layer.empty as TelemetryLayer;

  const shared = sharedFromConfig(config);
  const exporters = [traceExporter, metricsExporter, logsExporter]
    .map((build) => build(config, shared))
    .filter((exporter): exporter is ExportLayer => exporter !== undefined);
  const combined = exporters.reduce(
    (all, exporter) => Layer.merge(all, exporter),
    asExportLayer(Layer.empty),
  );

  return asTelemetryLayer(
    Layer.merge(combined, OtlpExporter.layerFlusher).pipe(
      Layer.provide(OtlpSerialization.layerJson),
      Layer.provide(FetchHttpClient.layer),
    ),
  );
};

/** Flushes buffered telemetry when a flusher is present. */
export const flush: Effect.Effect<void> = Effect.serviceOption(OtlpExporter.Flusher).pipe(
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.void,
      onSome: (flusher) => flusher.flush,
    }),
  ),
);

/** Flushes buffered telemetry; requires an exporter layer. */
export const flushRequired: Effect.Effect<void, never, OtlpExporter.Flusher> = Effect.flatMap(
  OtlpExporter.Flusher,
  (flusher) => flusher.flush,
);

/** The environment-configured telemetry Layer. */
export const layerFromEnv: TelemetryLayer = asTelemetryLayer(
  Layer.unwrap(envFromProcess.pipe(Effect.map((env) => layer(configFromEnv(env))))),
);

/** The public telemetry namespace, also available through named exports. */
export const Telemetry = {
  Spans: TelemetrySpans,
  Metrics: TelemetryMetrics,
  configFromEnv,
  layer,
  layerFromEnv,
  consoleTracerLayer,
  withSpan,
  recordOperation,
  count,
  histogram,
  flush,
  flushRequired,
  describeError,
} as const;
