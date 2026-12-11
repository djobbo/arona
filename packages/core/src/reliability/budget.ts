import { Predicate, Schema } from "effect";
import { CodedErrorFields } from "../error";

/** The chat providers Arona renders for. */
export type RenderPlatform = "discord" | "slack";

/** One way a rendered message exceeds a provider limit. */
export const BudgetViolationSchema = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  limit: Schema.Int,
  actual: Schema.Int,
});

export type BudgetViolation = typeof BudgetViolationSchema.Type;

/** A serialized message that cannot be sent under the provider's limits. */
export class RenderBudgetError extends Schema.TaggedError<
  RenderBudgetError,
  { readonly brand: unique symbol }
>()("RenderBudgetError", {
  platform: Schema.Literals(["discord", "slack"]),
  message: Schema.String,
  violations: Schema.Array(BudgetViolationSchema),
  ...CodedErrorFields,
}) {}

/** Slack Block Kit limits for one message. */
export interface SlackBudget {
  /** Maximum blocks in a message. Slack rejects 51. */
  readonly maxBlocks: number;
  /** Maximum elements in one Actions block. */
  readonly maxActionsElements: number;
}

/** Discord Components V2 limits for one message. */
export interface DiscordBudget {
  /** Maximum components across the whole message, nested included. */
  readonly maxComponents: number;
  /** Maximum action rows in one message. */
  readonly maxActionRows: number;
  /** Maximum components in one action row. */
  readonly maxComponentsPerRow: number;
  /** Maximum options in one select menu. */
  readonly maxSelectOptions: number;
  /** Maximum text content across text-display components. */
  readonly maxCharacters: number;
}

export const slackBudget: SlackBudget = {
  maxBlocks: 50,
  maxActionsElements: 25,
};

export const discordBudget: DiscordBudget = {
  maxComponents: 40,
  maxActionRows: 5,
  maxComponentsPerRow: 5,
  maxSelectOptions: 25,
  maxCharacters: 4_000,
};

const violation = (
  code: string,
  message: string,
  limit: number,
  actual: number,
): BudgetViolation => ({ code, message, limit, actual });

/** A JSON object view of an unknown payload. */
type Json = { readonly [key: PropertyKey]: unknown };

const jsonOf = (value: unknown): Json | undefined =>
  Predicate.isObject(value) ? value : undefined;

const isUnknownArray = Schema.is(Schema.Array(Schema.Unknown));

const numberField = (value: Json, key: string): number | undefined => {
  const field = value[key];
  return Predicate.isNumber(field) && Number.isFinite(field) ? field : undefined;
};

const arrayField = (value: Json, key: string): ReadonlyArray<unknown> | undefined => {
  const field = value[key];
  return isUnknownArray(field) ? field : undefined;
};

const componentsOf = (payload: unknown): ReadonlyArray<unknown> => {
  if (isUnknownArray(payload)) return payload;
  const record = jsonOf(payload);
  return record === undefined ? [] : (arrayField(record, "components") ?? []);
};

interface ComponentCounts {
  total: number;
  actionRows: number;
  characters: number;
  largestRow: number;
  largestSelect: number;
}

/** Discord component-type constants used to measure a payload. */
const ACTION_ROW = 1;
const STRING_SELECT = 3;

const countComponents = (children: ReadonlyArray<unknown>, counts: ComponentCounts): void => {
  for (const child of children) {
    const component = jsonOf(child);
    if (component === undefined) continue;
    const type = numberField(component, "type");
    if (type === undefined) continue;
    counts.total += 1;

    const nested = arrayField(component, "components");
    if (type === ACTION_ROW) {
      counts.actionRows += 1;
      counts.largestRow = Math.max(counts.largestRow, nested?.length ?? 0);
    }
    if (type === STRING_SELECT) {
      counts.largestSelect = Math.max(
        counts.largestSelect,
        arrayField(component, "options")?.length ?? 0,
      );
    }
    const content = component["content"];
    if (Predicate.isString(content)) counts.characters += content.length;
    if (nested !== undefined) countComponents(nested, counts);
  }
};

/** Measures a serialized Discord `components` payload (an array or snapshot). */
export const measureDiscord = (payload: unknown): ComponentCounts => {
  const counts: ComponentCounts = {
    total: 0,
    actionRows: 0,
    characters: 0,
    largestRow: 0,
    largestSelect: 0,
  };
  countComponents(componentsOf(payload), counts);
  return counts;
};

const slackBlocksOf = (payload: unknown): ReadonlyArray<unknown> =>
  isUnknownArray(payload) ? payload : [];

/** Validates a serialized Slack Block Kit payload against the message limits. */
export const validateSlackBudget = (
  payload: unknown,
  budget: SlackBudget = slackBudget,
): ReadonlyArray<BudgetViolation> => {
  const blocks = slackBlocksOf(payload);
  const violations: BudgetViolation[] = [];
  if (blocks.length > budget.maxBlocks) {
    violations.push(
      violation(
        "too-many-blocks",
        `Slack accepts at most ${budget.maxBlocks} blocks per message`,
        budget.maxBlocks,
        blocks.length,
      ),
    );
  }
  for (const [index, block] of blocks.entries()) {
    const record = jsonOf(block);
    if (record === undefined || record["type"] !== "actions") continue;
    const elements = arrayField(record, "elements")?.length ?? 0;
    if (elements > budget.maxActionsElements) {
      violations.push(
        violation(
          "too-many-actions-elements",
          `Slack accepts at most ${budget.maxActionsElements} elements in Actions block ${index}`,
          budget.maxActionsElements,
          elements,
        ),
      );
    }
  }
  return violations;
};

/** Validates a serialized Discord `components` payload against the message limits. */
export const validateDiscordBudget = (
  payload: unknown,
  budget: DiscordBudget = discordBudget,
): ReadonlyArray<BudgetViolation> => {
  const counts = measureDiscord(payload);
  const violations: BudgetViolation[] = [];
  if (counts.total > budget.maxComponents) {
    violations.push(
      violation(
        "too-many-components",
        `Discord accepts at most ${budget.maxComponents} components per message`,
        budget.maxComponents,
        counts.total,
      ),
    );
  }
  if (counts.actionRows > budget.maxActionRows) {
    violations.push(
      violation(
        "too-many-action-rows",
        `Discord accepts at most ${budget.maxActionRows} action rows per message`,
        budget.maxActionRows,
        counts.actionRows,
      ),
    );
  }
  if (counts.largestRow > budget.maxComponentsPerRow) {
    violations.push(
      violation(
        "too-many-row-components",
        `Discord accepts at most ${budget.maxComponentsPerRow} components in one action row`,
        budget.maxComponentsPerRow,
        counts.largestRow,
      ),
    );
  }
  if (counts.largestSelect > budget.maxSelectOptions) {
    violations.push(
      violation(
        "too-many-select-options",
        `Discord accepts at most ${budget.maxSelectOptions} options in one select menu`,
        budget.maxSelectOptions,
        counts.largestSelect,
      ),
    );
  }
  if (counts.characters > budget.maxCharacters) {
    violations.push(
      violation(
        "too-much-text",
        `Discord accepts at most ${budget.maxCharacters} characters of message text`,
        budget.maxCharacters,
        counts.characters,
      ),
    );
  }
  return violations;
};

/** Validates a serialized payload for its platform. */
export const validateRenderBudget = (
  platform: RenderPlatform,
  payload: unknown,
): ReadonlyArray<BudgetViolation> =>
  platform === "slack" ? validateSlackBudget(payload) : validateDiscordBudget(payload);

const formatViolation = (item: BudgetViolation): string =>
  `${item.message} (limit ${item.limit}, actual ${item.actual})`;

/**
 * Throws `RenderBudgetError` when a serialized message exceeds its provider's
 * limits. Called by both serializers, so a message that would fail at the API
 * fails at the render boundary instead, in tests and at build time.
 */
export const assertRenderBudget = <A>(platform: RenderPlatform, payload: A): A => {
  const violations = validateRenderBudget(platform, payload);
  if (violations.length === 0) return payload;
  throw new RenderBudgetError({
    platform,
    message: `${platform} message exceeds the render budget: ${violations
      .map(formatViolation)
      .join("; ")}`,
    violations,
    code: "arona/render-budget",
    repair: "Split the message or trim its blocks/components before sending it.",
  });
};
