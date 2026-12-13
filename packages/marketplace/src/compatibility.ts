import type { CompatibilityReason } from "./errors";
import { manifestPeers, type Manifest } from "./manifest";
import { isVersion, parseRange, parseVersion, satisfies } from "./semver";
import { Option } from "effect";

/** Versions the host provides. `arona` is required; peers are optional. */
export interface HostVersions {
  readonly arona: string;
  readonly peers?: Readonly<Record<string, string>> | undefined;
}

export interface CompatibilityReport {
  readonly compatible: boolean;
  readonly reasons: ReadonlyArray<CompatibilityReason>;
}

const reject = (
  scope: string,
  constraint: string,
  actual: string,
  message: string,
): CompatibilityReason => ({ scope, constraint, actual, message });

const checkRange = (
  scope: string,
  constraint: string,
  actual: string,
): Option.Option<CompatibilityReason> => {
  if (!isVersion(actual)) {
    return Option.some(reject(scope, constraint, actual, "Host version is not a semantic version"));
  }
  const range = parseRange(constraint);
  const version = parseVersion(actual);
  if (Option.isNone(range) || Option.isNone(version)) {
    return Option.some(
      reject(scope, constraint, actual, "Constraint is not a semantic version range"),
    );
  }
  return satisfies(version.value, range.value)
    ? Option.none()
    : Option.some(
        reject(scope, constraint, actual, `Host version ${actual} does not satisfy ${constraint}`),
      );
};

/**
 * Checks a release against the host it is about to run on.
 *
 * A report is data, not an error: installers decide whether to reject, warn or
 * select an older release. {@link Marketplace.plan} rejects by default.
 */
export const checkCompatibility = (manifest: Manifest, host: HostVersions): CompatibilityReport => {
  const reasons: Array<CompatibilityReason> = [];

  const arona = checkRange("arona", manifest.compatibility.arona, host.arona);
  if (Option.isSome(arona)) reasons.push(arona.value);

  for (const [peer, constraint] of Object.entries(manifestPeers(manifest))) {
    const actual = host.peers?.[peer];
    if (actual === undefined) {
      reasons.push(reject(peer, constraint, "", `Host does not provide ${peer}`));
      continue;
    }
    const reason = checkRange(peer, constraint, actual);
    if (Option.isSome(reason)) reasons.push(reason.value);
  }

  return { compatible: reasons.length === 0, reasons };
};

/** Whether a manifest is compatible with a host. */
export const isCompatible = (manifest: Manifest, host: HostVersions): boolean =>
  checkCompatibility(manifest, host).compatible;
