import type { ManifestIssue } from "./errors";
import type { Manifest, ManifestInspection, PackageRelease } from "./manifest";
import type { InstallPlan, PublishInput, SearchResult } from "./registry";
import type { Payout } from "./revenue";
import { Option } from "effect";

/**
 * CLI-friendly JSON rendering.
 *
 * Every function returns a complete document ending in a newline, so a command
 * can print it with `Console.log` (or a shell can redirect it) without adding
 * punctuation. The `ok` discriminator lets scripts branch without parsing prose.
 */

/** Serializes any typed value with stable two-space indentation. */
export const encodeJson = <A>(value: A): string => {
  const serialized = JSON.stringify(value, null, 2);
  return serialized === undefined ? "null\n" : `${serialized}\n`;
};

export interface ErrorDocument {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly issues?: ReadonlyArray<ManifestIssue>;
}

/** A machine-readable failure document. */
export const errorJson = (error: ErrorDocument): string => encodeJson(error);

/** A published release. */
export const publishedJson = (release: PackageRelease): string => encodeJson({ ok: true, release });

/** One manifest. */
export const manifestJson = (manifest: Manifest): string => encodeJson({ ok: true, manifest });

/** A version list, newest first. */
export const versionsJson = (name: string, manifests: ReadonlyArray<Manifest>): string =>
  encodeJson({ ok: true, name, versions: manifests });

/** A search page. */
export const searchJson = (result: SearchResult): string => encodeJson({ ok: true, ...result });

/** A dry-run install plan. */
export const planJson = (plan: InstallPlan): string => encodeJson({ ok: true, plan });

/** Revenue and payout metadata. */
export const payoutJson = (payout: Payout): string => encodeJson({ ok: true, payout });

/** A non-failing manifest validation result. */
export const validationJson = (inspection: ManifestInspection): string =>
  encodeJson({
    ok: inspection.valid,
    valid: inspection.valid,
    issues: inspection.issues,
    manifest: Option.match(inspection.manifest, {
      onNone: () => null,
      onSome: (manifest) => manifest,
    }),
  });

/** The body a publish command prints before sending it. */
export const publishPayloadJson = (
  input: PublishInput & { readonly artifactBase64?: string },
): string =>
  encodeJson({
    manifest: input.manifest,
    ...(input.artifactBase64 === undefined ? {} : { artifactBase64: input.artifactBase64 }),
  });
