import { Effect, Layer, Schema } from "effect";
import { Digest } from "effect/crypto";
import { Base64 } from "effect/encoding";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { describe, expect, it } from "@effect/vitest";
import { handle, httpHandler, type RegistryResponse } from "./http";
import { integrityOfText } from "./integrity";
import { Marketplace, marketplaceLayer } from "./registry";
import { marketplaceMemoryStoreLayer } from "./store";
import { manifestInput } from "./testing/fixtures";

const marketplaceServices = marketplaceLayer().pipe(
  Layer.provide(Layer.merge(marketplaceMemoryStoreLayer, Digest.layerWebCrypto)),
);

const testLayer: Layer.Layer<Marketplace | Digest.Digest> = Layer.merge(
  marketplaceServices,
  Digest.layerWebCrypto,
);

const record = Schema.Record(Schema.String, Schema.Unknown);

const document = (response: RegistryResponse): Readonly<Record<string, unknown>> =>
  Schema.decodeUnknownSync(record)(JSON.parse(response.body));

const get = (path: string, query: Readonly<Record<string, string | undefined>> = {}) =>
  handle({ method: "GET", path, query });

const publishBody = (text: string, overrides: Readonly<Record<string, unknown>> = {}) =>
  Effect.gen(function* () {
    const integrity = yield* integrityOfText(text);
    return JSON.stringify({
      manifest: manifestInput({ ...overrides, integrity }),
      artifactBase64: Base64.encode(new TextEncoder().encode(text)),
    });
  });

const counterPath = `/packages/${encodeURIComponent("@arona/counter")}`;

describe("registry HTTP API", () => {
  it.effect("serves registry info", () =>
    Effect.gen(function* () {
      const response = yield* get("/");
      expect(response.status).toBe(200);
      expect(document(response)).toMatchObject({
        ok: true,
        data: { service: "@arona/marketplace" },
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("publishes and reads back a release", () =>
    Effect.gen(function* () {
      const text = "export const counter = 1;";
      const body = yield* publishBody(text, { version: "1.0.0" });
      const published = yield* handle({
        method: "POST",
        path: "/packages",
        query: {},
        body,
      });
      expect(published.status).toBe(201);

      const versions = yield* get(counterPath);
      expect(versions.status).toBe(200);
      expect(document(versions)).toMatchObject({
        ok: true,
        data: [{ version: "1.0.0", name: "@arona/counter" }],
      });

      const manifest = yield* get(`${counterPath}/1.0.0`);
      expect(document(manifest)).toMatchObject({
        ok: true,
        data: { name: "@arona/counter", version: "1.0.0", kind: "component" },
      });

      const install = yield* get(`${counterPath}/1.0.0/install`, { arona: "0.0.3" });
      expect(install.status).toBe(200);
      expect(document(install)).toMatchObject({
        ok: true,
        data: {
          dryRun: true,
          root: { name: "@arona/counter", version: "1.0.0" },
          compatible: true,
        },
      });

      const revenue = yield* get(`${counterPath}/1.0.0/revenue`, { units: "3" });
      expect(document(revenue)).toMatchObject({
        ok: true,
        data: { units: 3, currency: "USD", amounts: { grossMinor: 3600 } },
      });

      const search = yield* get("/packages", { q: "counter" });
      expect(document(search)).toMatchObject({ ok: true, data: { total: 1 } });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects an invalid JSON body", () =>
    Effect.gen(function* () {
      const response = yield* handle({
        method: "POST",
        path: "/packages",
        query: {},
        body: "{not json",
      });
      expect(response.status).toBe(400);
      expect(document(response)).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects an invalid manifest with issues", () =>
    Effect.gen(function* () {
      const body = JSON.stringify({
        manifest: manifestInput({ version: "not-a-version" }),
      });
      const response = yield* handle({ method: "POST", path: "/packages", query: {}, body });
      expect(response.status).toBe(422);
      expect(document(response)).toMatchObject({
        ok: false,
        error: { code: "invalid_manifest" },
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects a tampered artifact", () =>
    Effect.gen(function* () {
      const body = JSON.stringify({
        manifest: manifestInput({ version: "1.0.0" }),
        artifactBase64: Base64.encode(new TextEncoder().encode("tampered")),
      });
      const response = yield* handle({ method: "POST", path: "/packages", query: {}, body });
      expect(response.status).toBe(409);
      expect(document(response)).toMatchObject({
        ok: false,
        error: { code: "integrity_mismatch" },
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("reports duplicate versions and incompatible installs", () =>
    Effect.gen(function* () {
      const text = "export const counter = 1;";
      const body = yield* publishBody(text, { version: "1.0.0" });
      yield* handle({ method: "POST", path: "/packages", query: {}, body });

      const duplicate = yield* handle({ method: "POST", path: "/packages", query: {}, body });
      expect(duplicate.status).toBe(409);
      expect(document(duplicate)).toMatchObject({
        error: { code: "version_exists" },
      });

      const incompatible = yield* get(`${counterPath}/1.0.0/install`, { arona: "2.0.0" });
      expect(incompatible.status).toBe(409);
      expect(document(incompatible)).toMatchObject({
        error: { code: "incompatible_host" },
      });

      const missingHost = yield* get(`${counterPath}/1.0.0/install`);
      expect(missingHost.status).toBe(400);

      const unknown = yield* get("/nope");
      expect(unknown.status).toBe(404);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("adapts an effect/http request", () =>
    Effect.gen(function* () {
      const web = new Request("http://registry.test/packages?q=counter");
      const response = yield* httpHandler.pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(web)),
      );
      expect(response.status).toBe(200);
    }).pipe(Effect.provide(testLayer)),
  );
});
