import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { decide, type Decision } from "./decision";

/**
 * The four states a panel can show, with an optional retry.
 *
 * The state lives in the Model rather than only in props so a host can move a
 * rendered panel from loading to ready with a message, and a painted copy
 * keeps what the reader last saw.
 */

export const State = Schema.Literals(["loading", "empty", "error", "ready"]);

export type State = typeof State.Type;

export const Props = Schema.Struct({
  state: State,
  title: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
  retryLabel: Schema.optional(Schema.String),
});

export type Props = typeof Props.Type;

export const Model = Schema.Struct({
  state: State,
  retries: Schema.Finite,
});

export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  Shown: { state: State },
  ClickedRetry: {},
});

export type Message = typeof Message.Type;

export const Event = UiSchema.TaggedEnum({
  Retried: { attempt: Schema.Finite },
});

export type Event = typeof Event.Type;

/** The panel starts in the state its props name. */
export const init = (props: Props): Model => ({ state: props.state, retries: 0 });

/** The default headline for a state. */
export const headline = (state: State): string => {
  switch (state) {
    case "loading":
      return "Loading…";
    case "empty":
      return "Nothing here yet";
    case "error":
      return "Something went wrong";
    case "ready":
      return "Ready";
  }
};

/** Whether the state offers a retry control. */
export const canRetry = (state: State): boolean => state === "error" || state === "empty";

/** The pure update every platform wraps. */
export const transition = (model: Model, message: Message): Decision<Model, Event> =>
  Message.match(message, {
    Shown: ({ state }) => decide<Model, Event>({ ...model, state }),
    ClickedRetry: () =>
      canRetry(model.state)
        ? decide<Model, Event>({ ...model, retries: model.retries + 1 }, [
            Event.Retried({ attempt: model.retries + 1 }),
          ])
        : decide<Model, Event>(model),
  });

/** The retry control's visible label. */
export const retryLabel = (props: Props): string => props.retryLabel ?? "Try again";

/** The line under the headline, including the retry count when there is one. */
export const detail = (model: Model, props: Props): string | undefined => {
  const base = props.detail;
  if (model.retries === 0) return base;
  const attempt = `Retry ${model.retries}.`;
  return base === undefined || base.length === 0 ? attempt : `${base} ${attempt}`;
};
