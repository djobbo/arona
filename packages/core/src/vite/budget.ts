import path from "node:path";
import { pathToFileURL } from "node:url";
import { Predicate } from "effect";
import {
  validateRenderBudget,
  type BudgetViolation,
  type RenderPlatform,
} from "../reliability/budget";

/** One serialized message validated at build time. */
export interface BudgetPreview {
  readonly name: string;
  readonly platform: RenderPlatform;
  readonly payload: unknown;
}

/** The shape a previews module must export. */
export interface BudgetPreviewsModule {
  readonly previews: ReadonlyArray<BudgetPreview>;
}

/** One preview that would fail at the provider. */
export interface PreviewFailure {
  readonly name: string;
  readonly platform: RenderPlatform;
  readonly violations: ReadonlyArray<BudgetViolation>;
}

const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  Predicate.isObject(value) ? value : undefined;

const previewOf = (value: unknown, index: number): BudgetPreview => {
  const record = recordOf(value);
  const name = record?.["name"];
  const platform = record?.["platform"];
  if (
    record === undefined ||
    typeof name !== "string" ||
    (platform !== "discord" && platform !== "slack")
  ) {
    throw new Error(
      `Render budget preview ${index} must be { name: string, platform: "discord" | "slack", payload }; got ${JSON.stringify(value)}`,
    );
  }
  return { name, platform, payload: record["payload"] };
};

/** Validates the module shape a `budgetPreviews` module must export. */
export const readPreviews = (module: unknown): ReadonlyArray<BudgetPreview> => {
  const record = recordOf(module);
  const previews = record?.["previews"];
  if (!Array.isArray(previews)) {
    throw new Error('A render budget previews module must export "previews"');
  }
  return previews.map(previewOf);
};

/**
 * Loads a previews module from the project root.
 *
 * Node's built-in TypeScript stripping (Node 22.18+) runs the module, so the
 * project's previews can import package exports and relative `.ts` helpers
 * without a second Vite build. Path aliases that only exist in a bundler are
 * not resolved here.
 */
export const loadPreviews = async (options: {
  readonly root: string;
  readonly module: string;
}): Promise<ReadonlyArray<BudgetPreview>> => {
  const file = path.resolve(options.root, options.module);
  const loaded: unknown = await import(pathToFileURL(file).href);
  return readPreviews(loaded);
};

/** The previews that would be rejected by their platform. */
export const previewFailures = (
  previews: ReadonlyArray<BudgetPreview>,
): ReadonlyArray<PreviewFailure> =>
  previews.flatMap((preview) => {
    const violations = validateRenderBudget(preview.platform, preview.payload);
    return violations.length === 0
      ? []
      : [{ name: preview.name, platform: preview.platform, violations }];
  });

/** A human-readable summary that names each failing preview and limit. */
export const formatPreviewFailures = (failures: ReadonlyArray<PreviewFailure>): string =>
  [
    "Render budget check failed:",
    ...failures.map(
      (failure) =>
        `  ${failure.name} (${failure.platform}): ${failure.violations
          .map((item) => `${item.code} (limit ${item.limit}, actual ${item.actual})`)
          .join(", ")}`,
    ),
  ].join("\n");
