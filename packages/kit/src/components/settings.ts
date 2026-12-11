import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { decide, type Decision } from "./decision";

/**
 * A settings form with select, radio and checkbox fields.
 *
 * The logical model is identical on both platforms: a single choice per
 * select or radio field, and a boolean per checkbox. Discord renders the
 * single-choice fields as select menus and the booleans as toggle buttons;
 * Slack renders every field as buttons because its Block Kit vocabulary has
 * no select in Arona. Both drive the same messages.
 */

export const Choice = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
});

export type Choice = typeof Choice.Type;

export const FieldKind = Schema.Literals(["select", "radio", "checkbox"]);

export type FieldKind = typeof FieldKind.Type;

export const Field = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: FieldKind,
  /** Required for select and radio; ignored for checkbox. */
  options: Schema.optional(Schema.Array(Choice)),
  /** The selected option id for select and radio. */
  defaultValue: Schema.optional(Schema.String),
  /** The initial state of a checkbox. */
  defaultChecked: Schema.optional(Schema.Boolean),
});

export type Field = typeof Field.Type;

export const Props = Schema.Struct({
  title: Schema.String,
  fields: Schema.Array(Field),
  saveLabel: Schema.optional(Schema.String),
  resetLabel: Schema.optional(Schema.String),
  cancelLabel: Schema.optional(Schema.String),
});

export type Props = typeof Props.Type;

export const Selection = Schema.Struct({
  fieldId: Schema.String,
  value: Schema.String,
});

export type Selection = typeof Selection.Type;

export const Toggle = Schema.Struct({
  fieldId: Schema.String,
  checked: Schema.Boolean,
});

export type Toggle = typeof Toggle.Type;

export const Status = Schema.Literals(["editing", "saved", "cancelled"]);

export type Status = typeof Status.Type;

export const Model = Schema.Struct({
  selections: Schema.Array(Selection),
  toggles: Schema.Array(Toggle),
  status: Status,
  dirty: Schema.Boolean,
});

export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  Selected: { fieldId: Schema.String, value: Schema.String },
  Toggled: { fieldId: Schema.String, checked: Schema.Boolean },
  ClickedSave: {},
  ClickedReset: {},
  ClickedCancel: {},
});

export type Message = typeof Message.Type;

export const Event = UiSchema.TaggedEnum({
  Saved: {
    selections: Schema.Array(Selection),
    toggles: Schema.Array(Toggle),
  },
  Cancelled: {},
});

export type Event = typeof Event.Type;

/** The choices a select or radio field offers. */
export const fieldChoices = (field: Field): ReadonlyArray<Choice> =>
  field.kind === "checkbox" ? [] : (field.options ?? []);

const choicesOf = fieldChoices;

const initialSelection = (field: Field): Selection => {
  if (field.kind === "checkbox") return { fieldId: field.id, value: "" };
  const choices = choicesOf(field);
  const fallback = choices[0];
  const selected = field.defaultValue ?? fallback?.id ?? "";
  return { fieldId: field.id, value: selected };
};

const initialToggle = (field: Field): Toggle => ({
  fieldId: field.id,
  checked: field.defaultChecked === true,
});

const initialSelections = (props: Props): ReadonlyArray<Selection> =>
  props.fields.map(initialSelection);

const initialToggles = (props: Props): ReadonlyArray<Toggle> => props.fields.map(initialToggle);

/** Builds the form with each field's default value. */
export const init = (props: Props): Model => ({
  selections: initialSelections(props),
  toggles: initialToggles(props),
  status: "editing",
  dirty: false,
});

/** The selected value of a single-choice field. */
export const selectionOf = (model: Model, fieldId: string): string | null =>
  model.selections.find((entry) => entry.fieldId === fieldId)?.value ?? null;

/** The state of a checkbox field. */
export const checkedOf = (model: Model, fieldId: string): boolean =>
  model.toggles.find((entry) => entry.fieldId === fieldId)?.checked === true;

/** Whether the save control should appear enabled. */
export const canSave = (model: Model): boolean => model.status !== "cancelled" && model.dirty;

const editing = (model: Model): Model =>
  model.status === "cancelled" ? model : { ...model, status: "editing", dirty: true };

/** The pure update every platform wraps. */
export const transition = (model: Model, message: Message, props: Props): Decision<Model, Event> =>
  Message.match(message, {
    Selected: ({ fieldId, value }) => {
      if (model.status === "cancelled") return decide<Model, Event>(model);
      const field = props.fields.find((candidate) => candidate.id === fieldId);
      if (field === undefined || field.kind === "checkbox") return decide<Model, Event>(model);
      if (!choicesOf(field).some((choice) => choice.id === value))
        return decide<Model, Event>(model);
      return decide<Model, Event>(
        editing({
          ...model,
          selections: model.selections.map((entry) =>
            entry.fieldId === fieldId ? { ...entry, value } : entry,
          ),
        }),
      );
    },
    Toggled: ({ fieldId, checked }) => {
      if (model.status === "cancelled") return decide<Model, Event>(model);
      const field = props.fields.find((candidate) => candidate.id === fieldId);
      if (field === undefined || field.kind !== "checkbox") return decide<Model, Event>(model);
      return decide<Model, Event>(
        editing({
          ...model,
          toggles: model.toggles.map((entry) =>
            entry.fieldId === fieldId ? { ...entry, checked } : entry,
          ),
        }),
      );
    },
    ClickedSave: () => {
      if (model.status === "cancelled") return decide<Model, Event>(model);
      if (model.status === "saved" && !model.dirty) return decide<Model, Event>(model);
      return decide<Model, Event>({ ...model, status: "saved", dirty: false }, [
        Event.Saved({ selections: model.selections, toggles: model.toggles }),
      ]);
    },
    ClickedReset: () => {
      if (model.status === "cancelled") return decide<Model, Event>(model);
      return decide<Model, Event>({
        selections: initialSelections(props),
        toggles: initialToggles(props),
        status: "editing",
        dirty: false,
      });
    },
    ClickedCancel: () =>
      model.status === "cancelled"
        ? decide<Model, Event>(model)
        : decide<Model, Event>({ ...model, status: "cancelled", dirty: false }, [
            Event.Cancelled(),
          ]),
  });

/** The save control's visible label. */
export const saveLabel = (props: Props): string => props.saveLabel ?? "Save settings";

/** The reset control's visible label. */
export const resetLabel = (props: Props): string => props.resetLabel ?? "Reset";

/** The cancel control's visible label. */
export const cancelLabel = (props: Props): string => props.cancelLabel ?? "Cancel";
