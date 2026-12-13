import { Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import { describe, expect, it } from "@effect/vitest";
import {
  DependencyRangeUnsatisfied,
  IncompatibleHost,
  IntegrityMismatch,
  InvalidRange,
  MissingDependency,
  PackageNotFound,
  PublisherMismatch,
  VersionExists,
  VersionNotFound,
} from "./errors";
import { integrityOfText } from "./integrity";
import { Marketplace, marketplaceLayer, type MarketplaceShape } from "./registry";
import { marketplaceMemoryStoreLayer } from "./store";
import { makeManifest, type ManifestOverrides } from "./testing/fixtures";

const host = { arona: "0.0.3" };

const marketplaceServices = marketplaceLayer().pipe(
  Layer.provide(Layer.merge(marketplaceMemoryStoreLayer, Digest.layerWebCrypto)),
);

const testLayer: Layer.Layer<Marketplace | Digest.Digest> = Layer.merge(
  marketplaceServices,
  Digest.layerWebCrypto,
);

const artifactFor = (name: string, version: string): string =>
  `export const component = ${JSON.stringify({ name, version })};`;

const publishText = (
  marketplace: MarketplaceShape,
  text: string,
  overrides: ManifestOverrides = {},
) =>
  Effect.gen(function* () {
    const integrity = yield* integrityOfText(text);
    return yield* marketplace.publish({
      manifest: makeManifest({ ...overrides, integrity }),
      artifact: new TextEncoder().encode(text),
    });
  });

const publishStandard = (
  marketplace: MarketplaceShape,
  name: string,
  version: string,
  overrides: ManifestOverrides = {},
) => publishText(marketplace, artifactFor(name, version), { ...overrides, name, version });

describe("publishing", () => {
  it.effect("publishes an artifact whose digest matches the manifest", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      const text = artifactFor("@arona/counter", "1.0.0");
      const release = yield* publishText(marketplace, text, { version: "1.0.0" });
      expect(release.manifest.version).toBe("1.0.0");
      expect(release.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(release.manifest.integrity).toBe(yield* integrityOfText(text));
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("treats published versions as immutable", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      const text = artifactFor("@arona/counter", "1.0.0");
      yield* publishText(marketplace, text, { version: "1.0.0" });
      const integrity = yield* integrityOfText(text);
      const error = yield* Effect.flip(
        marketplace.publish({
          manifest: makeManifest({ version: "1.0.0", integrity }),
          artifact: new TextEncoder().encode(text),
        }),
      );
      expect(error).toBeInstanceOf(VersionExists);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects a new version from a different publisher", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* publishText(marketplace, artifactFor("@arona/counter", "1.0.0"), {
        version: "1.0.0",
      });
      const text = artifactFor("@arona/counter", "1.1.0");
      const integrity = yield* integrityOfText(text);
      const error = yield* Effect.flip(
        marketplace.publish({
          manifest: makeManifest({
            version: "1.1.0",
            integrity,
            publisher: { id: "evil", name: "Evil" },
          }),
          artifact: new TextEncoder().encode(text),
        }),
      );
      expect(error).toBeInstanceOf(PublisherMismatch);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects a tampered artifact", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      const integrity = yield* integrityOfText(artifactFor("@arona/counter", "1.0.0"));
      const error = yield* Effect.flip(
        marketplace.publish({
          manifest: makeManifest({ integrity }),
          artifact: new TextEncoder().encode("tampered"),
        }),
      );
      expect(error).toBeInstanceOf(IntegrityMismatch);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("can require artifact bytes on publish", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      const error = yield* Effect.flip(
        marketplace.publish({ manifest: makeManifest({ version: "1.0.0" }) }),
      );
      expect(error).toBeInstanceOf(IntegrityMismatch);
    }).pipe(
      Effect.provide(
        Layer.merge(
          marketplaceLayer({ requireArtifact: true }).pipe(
            Layer.provide(Layer.merge(marketplaceMemoryStoreLayer, Digest.layerWebCrypto)),
          ),
          Digest.layerWebCrypto,
        ),
      ),
    ),
  );
});

describe("version resolution", () => {
  it.effect("picks the highest satisfying release", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* publishStandard(marketplace, "@arona/counter", "1.0.0");
      yield* publishStandard(marketplace, "@arona/counter", "1.4.0");
      yield* publishStandard(marketplace, "@arona/counter", "1.5.0-beta.1");

      const stable = yield* marketplace.resolve("@arona/counter", "^1.0.0");
      expect(stable.manifest.version).toBe("1.4.0");

      const prerelease = yield* marketplace.resolve("@arona/counter", "^1.0.0", {
        includePrerelease: true,
      });
      expect(prerelease.manifest.version).toBe("1.5.0-beta.1");

      const versions = yield* marketplace.versions("@arona/counter");
      expect(versions.map((manifest) => manifest.version)).toEqual([
        "1.5.0-beta.1",
        "1.4.0",
        "1.0.0",
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("reports missing packages, missing versions and bad ranges", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* publishStandard(marketplace, "@arona/counter", "1.0.0");

      expect(yield* Effect.flip(marketplace.resolve("@arona/absent", "*"))).toBeInstanceOf(
        PackageNotFound,
      );
      expect(yield* Effect.flip(marketplace.resolve("@arona/counter", "^2.0.0"))).toBeInstanceOf(
        VersionNotFound,
      );
      expect(yield* Effect.flip(marketplace.resolve("@arona/counter", "latest"))).toBeInstanceOf(
        InvalidRange,
      );
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("search", () => {
  const seed = (marketplace: MarketplaceShape) =>
    Effect.gen(function* () {
      yield* publishStandard(marketplace, "@arona/counter", "1.0.0", {
        kind: "component",
        description: "A counter component",
        keywords: ["counter", "widget"],
        permissions: ["interactions", "storage"],
        pricing: { model: "one-time", currency: "USD", amountMinor: 1200, revenueShareBps: 8000 },
        publisher: { id: "arona", name: "Arona" },
      });
      yield* publishStandard(marketplace, "@arona/counter", "1.1.0", {
        kind: "component",
        description: "A counter component",
        keywords: ["counter", "widget"],
        permissions: ["interactions", "storage"],
        pricing: { model: "one-time", currency: "USD", amountMinor: 1500, revenueShareBps: 8000 },
        publisher: { id: "arona", name: "Arona" },
      });
      yield* publishStandard(marketplace, "@olaf/logger", "2.0.0", {
        kind: "plugin",
        description: "Structured logging for Arona",
        keywords: ["logging"],
        permissions: ["telemetry", "storage"],
        pricing: { model: "free", currency: "USD", amountMinor: 0, revenueShareBps: 9000 },
        publisher: { id: "olaf", name: "Olaf" },
      });
      yield* publishStandard(marketplace, "@arona/theme", "1.0.0", {
        kind: "template",
        description: "A starter theme",
        keywords: ["theme"],
        permissions: [],
        pricing: { model: "free", currency: "USD", amountMinor: 0, revenueShareBps: 9000 },
        publisher: { id: "arona", name: "Arona" },
      });
    });

  it.effect("searches text, kind, publisher, permissions and price", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* seed(marketplace);

      const counter = yield* marketplace.search({ text: "counter" });
      expect(counter.total).toBe(1);
      expect(counter.items[0]?.manifest.version).toBe("1.1.0");

      const plugins = yield* marketplace.search({ kind: "plugin" });
      expect(plugins.items.map((item) => item.manifest.name)).toEqual(["@olaf/logger"]);

      const byPublisher = yield* marketplace.search({ publisher: "arona" });
      expect(byPublisher.items.map((item) => item.manifest.name)).toEqual([
        "@arona/counter",
        "@arona/theme",
      ]);

      const telemetry = yield* marketplace.search({ permissions: ["telemetry"] });
      expect(telemetry.items.map((item) => item.manifest.name)).toEqual(["@olaf/logger"]);

      const free = yield* marketplace.search({ maxPriceMinor: 0 });
      expect(free.items.map((item) => item.manifest.name)).toEqual([
        "@arona/theme",
        "@olaf/logger",
      ]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("filters by host compatibility and pages results", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* seed(marketplace);

      const compatible = yield* marketplace.search({
        compatibleWith: { arona: "0.0.3" },
      });
      expect(compatible.total).toBe(3);

      const incompatible = yield* marketplace.search({
        compatibleWith: { arona: "2.0.0" },
      });
      expect(incompatible.total).toBe(0);

      const page = yield* marketplace.search({ limit: 1, offset: 1 });
      expect(page.total).toBe(3);
      expect(page.limit).toBe(1);
      expect(page.offset).toBe(1);
      expect(page.items.length).toBe(1);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("install planning", () => {
  it.effect("orders dependencies before dependents and totals charges", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* publishStandard(marketplace, "@arona/logger", "2.1.0", {
        kind: "plugin",
        permissions: ["telemetry", "storage"],
        pricing: { model: "free", currency: "USD", amountMinor: 0, revenueShareBps: 9000 },
      });
      yield* publishStandard(marketplace, "@arona/app", "1.0.0", {
        dependencies: { "@arona/logger": "^2.0.0" },
        permissions: ["interactions"],
        pricing: { model: "one-time", currency: "USD", amountMinor: 1200, revenueShareBps: 8000 },
      });

      const plan = yield* marketplace.plan({ name: "@arona/app", host });
      expect(plan.dryRun).toBe(true);
      expect(plan.root).toEqual({ name: "@arona/app", version: "1.0.0" });
      expect(plan.steps.map((step) => step.name)).toEqual(["@arona/logger", "@arona/app"]);
      expect(plan.steps[0]?.reason).toBe("dependency");
      expect(plan.steps[0]?.requestedBy).toBe("@arona/app");
      expect(plan.steps[1]?.reason).toBe("root");
      expect(plan.permissions).toEqual(["interactions", "storage", "telemetry"]);
      expect(plan.charges.length).toBe(1);
      expect(plan.totals).toEqual([
        {
          currency: "USD",
          oneTimeMinor: 1200,
          subscriptionMonthlyMinor: 0,
          subscriptionYearlyMinor: 0,
          usageBased: false,
        },
      ]);
      expect(plan.compatible).toBe(true);
      expect(plan.warnings).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("resolves a requested range instead of the latest release", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* publishStandard(marketplace, "@arona/counter", "1.0.0");
      yield* publishStandard(marketplace, "@arona/counter", "1.4.0");
      const plan = yield* marketplace.plan({
        name: "@arona/counter",
        range: "~1.0.0",
        host,
      });
      expect(plan.root.version).toBe("1.0.0");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("reports a missing dependency", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* publishStandard(marketplace, "@arona/app", "1.0.0", {
        dependencies: { "@arona/logger": "^2.0.0" },
      });
      const error = yield* Effect.flip(marketplace.plan({ name: "@arona/app", host }));
      expect(error).toBeInstanceOf(MissingDependency);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("reports a dependency range no release satisfies", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* publishStandard(marketplace, "@arona/logger", "1.0.0");
      yield* publishStandard(marketplace, "@arona/app", "1.0.0", {
        dependencies: { "@arona/logger": "^2.0.0" },
      });
      const error = yield* Effect.flip(marketplace.plan({ name: "@arona/app", host }));
      expect(error).toBeInstanceOf(DependencyRangeUnsatisfied);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("warns about a dependency cycle and still plans", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* publishStandard(marketplace, "@arona/app", "1.0.0", {
        dependencies: { "@arona/logger": "^1.0.0" },
      });
      yield* publishStandard(marketplace, "@arona/logger", "1.0.0", {
        dependencies: { "@arona/app": "^1.0.0" },
      });
      const plan = yield* marketplace.plan({ name: "@arona/app", host });
      expect(plan.warnings.some((warning) => warning.includes("Dependency cycle"))).toBe(true);
      expect(plan.steps.length).toBe(2);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("rejects an incompatible host, and reports it in a lenient plan", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* publishStandard(marketplace, "@arona/future", "2.0.0", {
        compatibility: { arona: ">=1.0.0 <2.0.0" },
      });
      const error = yield* Effect.flip(marketplace.plan({ name: "@arona/future", host }));
      expect(error).toBeInstanceOf(IncompatibleHost);

      const lenient = yield* marketplace.plan({
        name: "@arona/future",
        host,
        strictCompatibility: false,
      });
      expect(lenient.compatible).toBe(false);
      expect(lenient.compatibility[0]?.reasons[0]?.scope).toBe("arona");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("does not resolve dependencies when told to skip them", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* publishStandard(marketplace, "@arona/app", "1.0.0", {
        dependencies: { "@arona/absent": "^1.0.0" },
      });
      const plan = yield* marketplace.plan({
        name: "@arona/app",
        host,
        includeDependencies: false,
      });
      expect(plan.steps.map((step) => step.name)).toEqual(["@arona/app"]);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("registry revenue", () => {
  it.effect("computes payout metadata for a published subscription", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* publishStandard(marketplace, "@olaf/premium", "1.0.0", {
        pricing: {
          model: "subscription",
          currency: "USD",
          amountMinor: 1000,
          interval: "month",
          revenueShareBps: 8000,
        },
        publisher: { id: "olaf", name: "Olaf" },
      });
      const payout = yield* marketplace.revenue("@olaf/premium", "1.0.0", { units: 3 });
      expect(payout.amounts.grossMinor).toBe(3000);
      expect(payout.amounts.processingFeeMinor).toBe(87);
      expect(payout.amounts.netMinor).toBe(2913);
      expect(payout.amounts.publisherMinor).toBe(2330);
      expect(payout.amounts.platformMinor).toBe(583);
      expect(payout.payout.beneficiary).toBe("olaf");
      expect(payout.payout.amountMinor).toBe(2330);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("registry reads", () => {
  it.effect("finds releases and reports misses", () =>
    Effect.gen(function* () {
      const marketplace = yield* Marketplace;
      yield* publishStandard(marketplace, "@arona/counter", "1.0.0");
      const found = yield* marketplace.find("@arona/counter", "1.0.0");
      expect(found.name).toBe("@arona/counter");
      const missing = yield* Effect.flip(marketplace.find("@arona/counter", "2.0.0"));
      expect(missing).toBeInstanceOf(PackageNotFound);
    }).pipe(Effect.provide(testLayer)),
  );
});
