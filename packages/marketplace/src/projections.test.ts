import { Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import { describe, expect, it } from "@effect/vitest";
import * as Integrity from "./integrity";
import * as Registry from "./registry";
import * as Store from "./store";
import * as Fixtures from "./testing/fixtures";

const host = { arona: "0.0.3" };

const testLayer: Layer.Layer<Registry.Marketplace | Digest.Digest> = Layer.merge(
  Registry.marketplaceLayer().pipe(
    Layer.provide(Layer.merge(Store.marketplaceMemoryStoreLayer, Digest.layerWebCrypto)),
  ),
  Digest.layerWebCrypto,
);

describe("marketplace projections", () => {
  it.effect("exposes only the operations of its slice", () =>
    Effect.gen(function* () {
      const marketplace = yield* Registry.Marketplace;
      const { catalog, search, install, revenue } = Registry.projectMarketplace(marketplace);

      expect(Object.keys(catalog).sort()).toEqual(["find", "publish", "resolve", "versions"]);
      expect(Object.keys(search)).toEqual(["search"]);
      expect(Object.keys(install)).toEqual(["plan"]);
      expect(Object.keys(revenue)).toEqual(["revenue"]);

      // @ts-expect-error - installing stays in its own slice
      expect(catalog.plan).toBeUndefined();
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("delegates every slice to the same registry", () =>
    Effect.gen(function* () {
      const marketplace = yield* Registry.Marketplace;
      const { catalog, search, install, revenue } = Registry.projectMarketplace(marketplace);

      const text = `export const component = "counter";`;
      const integrity = yield* Integrity.integrityOfText(text);
      const release = yield* catalog.publish({
        manifest: Fixtures.makeManifest({ integrity }),
        artifact: new TextEncoder().encode(text),
      });
      expect((yield* catalog.versions(release.manifest.name)).length).toBe(1);
      expect((yield* catalog.find(release.manifest.name, release.manifest.version)).name).toBe(
        release.manifest.name,
      );

      const results = yield* search.search({ text: "counter" });
      expect(results.items.map((item) => item.manifest.name)).toEqual([release.manifest.name]);

      const plan = yield* install.plan({ name: release.manifest.name, host });
      expect(plan.root.version).toBe(release.manifest.version);

      const payout = yield* revenue.revenue(release.manifest.name, release.manifest.version, {
        units: 1,
      });
      expect(payout.payout.beneficiary).toBe("arona");
      expect(payout.payout.amountMinor).toBe(932);
    }).pipe(Effect.provide(testLayer)),
  );
});
