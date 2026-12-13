import { Effect, Option, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import {
  encodeJson,
  errorJson,
  manifestJson,
  publishPayloadJson,
  searchJson,
  validationJson,
  versionsJson,
} from "./json";
import { inspectManifest } from "./manifest";
import { makeManifest } from "./testing/fixtures";

const record = Schema.Record(Schema.String, Schema.Unknown);

const parse = (text: string): Readonly<Record<string, unknown>> => {
  expect(text.endsWith("\n")).toBe(true);
  return Schema.decodeUnknownSync(record)(JSON.parse(text));
};

const manifest = makeManifest();

const release = {
  manifest,
  publishedAt: "2026-01-01T00:00:00.000Z",
};

describe("CLI JSON output", () => {
  it("ends documents with a newline and serializes typed values", () => {
    expect(encodeJson({ ok: true })).toBe('{\n  "ok": true\n}\n');
    expect(parse(manifestJson(manifest))).toMatchObject({
      ok: true,
      manifest: { name: "@arona/counter" },
    });
    expect(parse(versionsJson("@arona/counter", [manifest]))).toMatchObject({
      ok: true,
      name: "@arona/counter",
      versions: [{ version: "1.2.3" }],
    });
  });

  it("renders search pages and errors", () => {
    const search = {
      total: 1,
      limit: 20,
      offset: 0,
      items: [release],
    };
    expect(parse(searchJson(search))).toMatchObject({ ok: true, total: 1, items: [{ manifest }] });
    expect(
      parse(
        errorJson({
          ok: false,
          code: "invalid_manifest",
          message: "Manifest failed validation",
          issues: [{ path: "pricing.amountMinor", message: "A free package must cost 0" }],
        }),
      ),
    ).toMatchObject({ ok: false, code: "invalid_manifest" });
  });

  it("renders validation results without failing", () => {
    const inspection = Effect.runSync(inspectManifest({ ...manifest, version: "not-a-version" }));
    expect(Option.isNone(inspection.manifest)).toBe(true);
    expect(parse(validationJson(inspection))).toMatchObject({
      ok: false,
      valid: false,
      manifest: null,
    });
  });

  it("keeps the publish payload artifact optional", () => {
    expect(parse(publishPayloadJson({ manifest }))).toMatchObject({ manifest });
    expect(parse(publishPayloadJson({ manifest, artifactBase64: "ZXhwb3J0" }))).toMatchObject({
      artifactBase64: "ZXhwb3J0",
    });
  });
});
