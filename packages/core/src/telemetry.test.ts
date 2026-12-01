import { Effect, Schema } from "effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { Telemetry, configFromEnv, layer, withSpan } from "./telemetry";

class TestFailure extends Schema.TaggedError<TestFailure, { readonly brand: unique symbol }>()(
  "TestFailure",
  {
    message: Schema.String,
  },
) {}

describe("configFromEnv", () => {
  it("is disabled without an endpoint", () => {
    const config = configFromEnv({});
    expect(config.enabled).toBe(false);
    expect(config.endpoint).toBeUndefined();
  });

  it("reads the OTLP endpoint, service, headers, and signals", () => {
    const config = configFromEnv({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318/",
      OTEL_SERVICE_NAME: "my-bot",
      OTEL_SERVICE_VERSION: "1.2.3",
      OTEL_EXPORTER_OTLP_HEADERS: "authorization=Bearer%20token, x-team=arona",
      OTEL_RESOURCE_ATTRIBUTES: "deployment.environment=production,service.namespace=arona",
      OTEL_EXPORTER_OTLP_COMPRESSION: "gzip",
      OTEL_METRICS_EXPORTER: "console",
      OTEL_BSP_SCHEDULE_DELAY: "250",
    });

    expect(config).toMatchObject({
      enabled: true,
      endpoint: "http://collector:4318",
      serviceName: "my-bot",
      serviceVersion: "1.2.3",
      compression: "gzip",
      metrics: false,
      traces: true,
      logs: true,
      tracerExportInterval: 250,
    });
    expect(config.headers).toEqual({
      authorization: "Bearer token",
      "x-team": "arona",
    });
    expect(config.attributes).toEqual({
      "deployment.environment": "production",
      "service.namespace": "arona",
    });
  });

  it("honours per-signal endpoint overrides", () => {
    const config = configFromEnv({
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://traces:4318/v1/traces",
      ARONA_TELEMETRY_TRACES: "false",
      ARONA_TELEMETRY_METRICS: "true",
    });

    expect(config.enabled).toBe(true);
    expect(config.tracesEndpoint).toBe("http://traces:4318/v1/traces");
    expect(config.traces).toBe(false);
    expect(config.metrics).toBe(true);
  });

  it("enables console tracing without an endpoint", () => {
    const config = configFromEnv({ ARONA_TELEMETRY_CONSOLE: "true" });
    expect(config.enabled).toBe(true);
    expect(config.console).toBe(true);
    expect(config.endpoint).toBeUndefined();

    const otelConfig = configFromEnv({ OTEL_TRACES_EXPORTER: "console" });
    expect(otelConfig.enabled).toBe(true);
    expect(otelConfig.console).toBe(true);
    expect(otelConfig.traces).toBe(true);
  });

  it("can be disabled explicitly", () => {
    expect(
      configFromEnv({
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
        OTEL_SDK_DISABLED: "true",
      }).enabled,
    ).toBe(false);
    expect(
      configFromEnv({
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
        ARONA_TELEMETRY: "0",
      }).enabled,
    ).toBe(false);
  });
});

describe("telemetry layers", () => {
  it("runs spans and effects when exporters are disabled", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const value = yield* withSpan(Effect.succeed(42), "test.operation", {
          attributes: { "messaging.system": "test" },
        });
        expect(value).toBe(42);
        yield* Telemetry.count("test.counter", 1, { result: "ok" });
        yield* Telemetry.histogram("test.histogram", 5, { result: "ok" });
      }).pipe(Effect.provide(layer({ enabled: false }))),
    ));

  it("propagates span failures", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          withSpan(Effect.fail(new TestFailure({ message: "boom" })), "test.failure"),
        );
        expect(error.message).toBe("boom");
      }),
    ));

  it("flushes when no exporter layer is present", () => Effect.runPromise(Telemetry.flush));

  it("prints finished spans to the console", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    return Effect.runPromise(
      withSpan(
        withSpan(Effect.succeed(1), "console.child", {
          attributes: { "messaging.system": "test" },
        }),
        "console.parent",
      ).pipe(
        Effect.provide(
          layer({
            console: true,
            traces: true,
            metrics: false,
            logs: false,
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            const lines = log.mock.calls.map((call) => String(call[0]));
            expect(
              lines.some(
                (line) => line.includes("console.child") && line.includes("messaging.system=test"),
              ),
            ).toBe(true);
            expect(lines.some((line) => line.includes("console.parent"))).toBe(true);
            expect(lines.some((line) => line.includes("  ✔ console.child"))).toBe(true);
            log.mockRestore();
          }),
        ),
      ),
    );
  });
});
