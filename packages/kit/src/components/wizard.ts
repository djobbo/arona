import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { decide, type Decision } from "./decision";

/**
 * A multi-step form with one choice per step.
 *
 * `Next` validates the current step before advancing: a required step with no
 * answer leaves the wizard in place with an error. A choice message carries
 * the step it was rendered for, so a stale control from an earlier render
 * cannot answer the wrong step. Completed and cancelled wizards are terminal.
 */

export const Choice = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
});

export type Choice = typeof Choice.Type;

export const Step = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  choices: Schema.Array(Choice),
  /** Defaults to required; `false` lets the reader skip the step. */
  required: Schema.optional(Schema.Boolean),
});

export type Step = typeof Step.Type;

export const Props = Schema.Struct({
  steps: Schema.Array(Step),
  nextLabel: Schema.optional(Schema.String),
  backLabel: Schema.optional(Schema.String),
  cancelLabel: Schema.optional(Schema.String),
  finishLabel: Schema.optional(Schema.String),
});

export type Props = typeof Props.Type;

export const Answers = Schema.Array(Schema.NullOr(Schema.String));

export type Answers = typeof Answers.Type;

export const Status = Schema.Literals(["editing", "completed", "cancelled"]);

export type Status = typeof Status.Type;

export const Model = Schema.Struct({
  step: Schema.Finite,
  answers: Answers,
  status: Status,
  error: Schema.NullOr(Schema.String),
});

export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  Chose: { step: Schema.Finite, choiceId: Schema.String },
  ClickedNext: {},
  ClickedBack: {},
  ClickedCancel: {},
});

export type Message = typeof Message.Type;

export const Event = UiSchema.TaggedEnum({
  Completed: { answers: Answers },
  Cancelled: {},
});

export type Event = typeof Event.Type;

/** The message shown when a required step has no answer. */
export const missingAnswer = "Choose an option to continue.";

/** Builds the first step with no answers. */
export const init = (props: Props): Model => ({
  step: 0,
  answers: props.steps.map(() => null),
  status: "editing",
  error: null,
});

/** The current step, or `undefined` when the wizard has no steps. */
export const current = (model: Model, props: Props): Step | undefined => props.steps[model.step];

/** Whether the current step still needs an answer. */
export const needsAnswer = (model: Model, props: Props): boolean => {
  const step = current(model, props);
  if (step === undefined) return false;
  return step.required !== false && model.answers[model.step] === null;
};

const withAnswer = (model: Model, step: number, choiceId: string): Model => {
  if (step !== model.step) return model;
  return {
    ...model,
    answers: model.answers.map((answer, at) => (at === step ? choiceId : answer)),
    error: null,
  };
};

/** The pure update every platform wraps. */
export const transition = (model: Model, message: Message, props: Props): Decision<Model, Event> =>
  Message.match(message, {
    Chose: ({ step, choiceId }) => {
      if (model.status !== "editing") return decide<Model, Event>(model);
      const declared = props.steps[step];
      if (declared === undefined) return decide<Model, Event>(model);
      if (!declared.choices.some((choice) => choice.id === choiceId))
        return decide<Model, Event>(model);
      return decide<Model, Event>(withAnswer(model, step, choiceId));
    },
    ClickedNext: () => {
      if (model.status !== "editing") return decide<Model, Event>(model);
      if (needsAnswer(model, props))
        return decide<Model, Event>({ ...model, error: missingAnswer });
      const last = model.step >= props.steps.length - 1;
      if (last) {
        return decide<Model, Event>({ ...model, status: "completed", error: null }, [
          Event.Completed({ answers: model.answers }),
        ]);
      }
      return decide<Model, Event>({ ...model, step: model.step + 1, error: null });
    },
    ClickedBack: () => {
      if (model.status !== "editing" || model.step === 0) return decide<Model, Event>(model);
      return decide<Model, Event>({ ...model, step: model.step - 1, error: null });
    },
    ClickedCancel: () =>
      model.status === "editing"
        ? decide<Model, Event>({ ...model, status: "cancelled", error: null }, [Event.Cancelled()])
        : decide<Model, Event>(model),
  });

/** The progress indicator, such as "Step 2 of 4". */
export const progress = (model: Model, props: Props): string =>
  props.steps.length === 0 ? "No steps" : `Step ${model.step + 1} of ${props.steps.length}`;

/** The next control's visible label: Finish on the last step. */
export const nextLabel = (model: Model, props: Props): string => {
  const last = props.steps.length === 0 || model.step >= props.steps.length - 1;
  return last ? (props.finishLabel ?? "Finish") : (props.nextLabel ?? "Next");
};

/** The back control's visible label. */
export const backLabel = (props: Props): string => props.backLabel ?? "Back";

/** The cancel control's visible label. */
export const cancelLabel = (props: Props): string => props.cancelLabel ?? "Cancel";

/** The answer chosen for one step. */
export const answerOf = (model: Model, step: number): string | null => model.answers[step] ?? null;
