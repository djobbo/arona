import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { clampPage } from "../limits";

/**
 * Pagination state, shared by every platform.
 *
 * The model stores the page the message shows, and the page count it was
 * built with. Updates are total: a page outside the range is clamped rather
 * than rejected, so a stale interaction from a previous render cannot leave
 * the indicator and the controls disagreeing.
 */

export const Props = Schema.Struct({
  /** How many pages the collection has; zero renders an empty indicator. */
  totalPages: Schema.Finite,
  /** The first page to show, one-based. Defaults to the first page. */
  initialPage: Schema.optional(Schema.Finite),
  /** The noun before the numbers, such as "Page" or "Result page". */
  label: Schema.optional(Schema.String),
});

export type Props = typeof Props.Type;

export const Model = Schema.Struct({
  page: Schema.Finite,
  totalPages: Schema.Finite,
});

export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  ClickedFirst: {},
  ClickedPrev: {},
  ClickedNext: {},
  ClickedLast: {},
});

export type Message = typeof Message.Type;

const pageCount = (totalPages: number): number =>
  Number.isFinite(totalPages) ? Math.max(0, Math.trunc(totalPages)) : 0;

/** Builds the first Model from props. */
export const init = (props: Props): Model => {
  const totalPages = pageCount(props.totalPages);
  return { page: clampPage(props.initialPage ?? 1, totalPages), totalPages };
};

const goTo = (model: Model, page: number): Model => ({
  ...model,
  page: clampPage(page, model.totalPages),
});

/** The pure update every platform component wraps. */
export const transition = (model: Model, message: Message): Model =>
  Message.match(message, {
    ClickedFirst: () => goTo(model, 1),
    ClickedPrev: () => goTo(model, model.page - 1),
    ClickedNext: () => goTo(model, model.page + 1),
    ClickedLast: () => goTo(model, model.totalPages),
  });

/** Whether a previous page exists. */
export const canGoPrev = (model: Model): boolean => model.page > 1;

/** Whether a next page exists. */
export const canGoNext = (model: Model): boolean => model.page < model.totalPages;

/** The visible page indicator. */
export const indicator = (model: Model, label?: string): string => {
  const noun = label === undefined || label.length === 0 ? "Page" : label;
  return model.totalPages === 0 ? "No pages" : `${noun} ${model.page} of ${model.totalPages}`;
};

/** Labels for the four controls, including the destination page. */
export const controlLabels = (): Readonly<
  Record<"first" | "previous" | "next" | "last", string>
> => ({
  first: "First page",
  previous: "Previous page",
  next: "Next page",
  last: "Last page",
});
