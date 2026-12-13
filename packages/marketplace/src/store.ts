import { Context, Effect, HashMap, Layer, Option, Ref } from "effect";
import type { StoreError } from "./errors";
import type { PackageRelease } from "./manifest";

/**
 * The registry storage contract. A registry only needs point reads, a version
 * list per package and a full scan for search; write-once versions make the
 * adapter small. {@link marketplaceMemoryStoreLayer} and the SQL adapter in
 * `store-sql` both implement it.
 */
export interface MarketplaceStoreShape {
  /** Inserts a new release. Returns `false` when the version already exists. */
  readonly put: (release: PackageRelease) => Effect.Effect<boolean, StoreError>;
  readonly get: (
    name: string,
    version: string,
  ) => Effect.Effect<Option.Option<PackageRelease>, StoreError>;
  readonly versions: (name: string) => Effect.Effect<ReadonlyArray<PackageRelease>, StoreError>;
  readonly all: Effect.Effect<ReadonlyArray<PackageRelease>, StoreError>;
  readonly remove: (name: string, version: string) => Effect.Effect<boolean, StoreError>;
}

/** The registry store, provided by a memory or SQL layer. */
export class MarketplaceStore extends Context.Service<MarketplaceStore, MarketplaceStoreShape>()(
  "@arona/marketplace/MarketplaceStore",
) {}

const releaseKey = (name: string, version: string): string => `${name}@${version}`;

const byName = (
  releases: Iterable<PackageRelease>,
  name: string,
): ReadonlyArray<PackageRelease> => {
  const found: Array<PackageRelease> = [];
  for (const release of releases) {
    if (release.manifest.name === name) found.push(release);
  }
  return found;
};

/** An in-process store, for tests, tooling and single-process registries. */
export const memoryStore: Effect.Effect<MarketplaceStoreShape> = Effect.gen(function* () {
  const releases = yield* Ref.make(HashMap.empty<string, PackageRelease>());

  const put = (release: PackageRelease): Effect.Effect<boolean, StoreError> =>
    Ref.modify(releases, (current) => {
      const key = releaseKey(release.manifest.name, release.manifest.version);
      return HashMap.has(current, key)
        ? ([false, current] as const)
        : ([true, HashMap.set(current, key, release)] as const);
    });

  const get = (
    name: string,
    version: string,
  ): Effect.Effect<Option.Option<PackageRelease>, StoreError> =>
    Ref.get(releases).pipe(
      Effect.map((current) => HashMap.get(current, releaseKey(name, version))),
    );

  const versions = (name: string): Effect.Effect<ReadonlyArray<PackageRelease>, StoreError> =>
    Ref.get(releases).pipe(Effect.map((current) => byName(HashMap.values(current), name)));

  const all = Ref.get(releases).pipe(Effect.map((current) => Array.from(HashMap.values(current))));

  const remove = (name: string, version: string): Effect.Effect<boolean, StoreError> =>
    Ref.modify(releases, (current) => {
      const key = releaseKey(name, version);
      return HashMap.has(current, key) ? [true, HashMap.remove(current, key)] : [false, current];
    });

  return { put, get, versions, all, remove };
});

/** A layer for {@link memoryStore}. */
export const marketplaceMemoryStoreLayer: Layer.Layer<MarketplaceStore> = Layer.effect(
  MarketplaceStore,
  memoryStore,
);
