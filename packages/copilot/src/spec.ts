import { Effect, Match, Schema } from "effect";
import { SpecInvalid } from "./errors";

/**
 * The authoring spec: a small, typed description of one of the component
 * patterns Arona ships examples for. The deterministic mapper turns a spec into
 * source; nothing here calls a model, a network, or the clock.
 */

/** Platform limits that the generated components stay inside. */
export const limits = {
  buttonLabel: 80,
  optionLabel: 100,
  optionValue: 100,
  text: 4_000,
  modalTitle: 45,
  fieldLabel: 45,
  fieldDescription: 100,
  placeholder: 150,
  modalFields: 5,
  selectOptions: 25,
  pollOptions: 25,
  settingsToggles: 25,
} as const;

const Command = Schema.Struct({
  /** Slash-command name, without the leading slash. */
  name: Schema.String,
  description: Schema.String,
});

/** Fields every pattern shares. */
const Meta = {
  /** PascalCase component name. */
  name: Schema.String,
  description: Schema.optional(Schema.String),
  /** When present, the generated file also exports a slash command. */
  command: Schema.optional(Command),
};

export const CounterSpec = Schema.Struct({
  ...Meta,
  pattern: Schema.Literal("counter"),
  /** Initial count. Defaults to 0. */
  initial: Schema.optional(Schema.Finite),
  /** Added per click. Defaults to 1. */
  step: Schema.optional(Schema.Finite),
  /** Heading text. Defaults to the component name. */
  label: Schema.optional(Schema.String),
});
export type CounterSpec = Schema.Schema.Type<typeof CounterSpec>;

export const PollSpec = Schema.Struct({
  ...Meta,
  pattern: Schema.Literal("poll"),
  question: Schema.String,
  options: Schema.Array(
    Schema.Struct({
      value: Schema.String,
      label: Schema.String,
    }),
  ),
  /** How many options one voter may select. Defaults to 1. */
  maxSelections: Schema.optional(Schema.Finite),
});
export type PollSpec = Schema.Schema.Type<typeof PollSpec>;

export const ApprovalSpec = Schema.Struct({
  ...Meta,
  pattern: Schema.Literal("approval"),
  request: Schema.String,
  approveLabel: Schema.optional(Schema.String),
  denyLabel: Schema.optional(Schema.String),
});
export type ApprovalSpec = Schema.Schema.Type<typeof ApprovalSpec>;

export const PaginationSpec = Schema.Struct({
  ...Meta,
  pattern: Schema.Literal("pagination"),
  pageSize: Schema.Finite,
  totalItems: Schema.Finite,
  /** Noun used in the page label. Defaults to "item". */
  itemLabel: Schema.optional(Schema.String),
});
export type PaginationSpec = Schema.Schema.Type<typeof PaginationSpec>;

export const FormField = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("text"),
    name: Schema.String,
    label: Schema.String,
    placeholder: Schema.optional(Schema.String),
    required: Schema.optional(Schema.Boolean),
    maxLength: Schema.optional(Schema.Finite),
  }),
  Schema.Struct({
    kind: Schema.Literal("paragraph"),
    name: Schema.String,
    label: Schema.String,
    placeholder: Schema.optional(Schema.String),
    required: Schema.optional(Schema.Boolean),
    maxLength: Schema.optional(Schema.Finite),
  }),
  Schema.Struct({
    kind: Schema.Literal("checkbox"),
    name: Schema.String,
    label: Schema.String,
    defaultChecked: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("select"),
    name: Schema.String,
    label: Schema.String,
    required: Schema.optional(Schema.Boolean),
    options: Schema.Array(
      Schema.Struct({
        value: Schema.String,
        label: Schema.String,
      }),
    ),
  }),
]);
export type FormField = Schema.Schema.Type<typeof FormField>;

export const FormSpec = Schema.Struct({
  ...Meta,
  pattern: Schema.Literal("form"),
  title: Schema.String,
  fields: Schema.Array(FormField),
  submitLabel: Schema.optional(Schema.String),
});
export type FormSpec = Schema.Schema.Type<typeof FormSpec>;

export const ToggleSpec = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  description: Schema.optional(Schema.String),
  default: Schema.Boolean,
});
export type ToggleSpec = Schema.Schema.Type<typeof ToggleSpec>;

export const SettingsSpec = Schema.Struct({
  ...Meta,
  pattern: Schema.Literal("settings"),
  title: Schema.String,
  toggles: Schema.Array(ToggleSpec),
});
export type SettingsSpec = Schema.Schema.Type<typeof SettingsSpec>;

export const ComponentSpec = Schema.Union([
  CounterSpec,
  PollSpec,
  ApprovalSpec,
  PaginationSpec,
  FormSpec,
  SettingsSpec,
]);
export type ComponentSpec = Schema.Schema.Type<typeof ComponentSpec>;

/** The pattern discriminants the mapper and migration understand. */
export const SpecPattern = Schema.Literals([
  "counter",
  "poll",
  "approval",
  "pagination",
  "form",
  "settings",
]);
export type SpecPattern = Schema.Schema.Type<typeof SpecPattern>;

/** Decodes untrusted JSON into a spec, reporting schema issues as `SpecInvalid`. */
export const decodeSpec = (input: unknown): Effect.Effect<ComponentSpec, SpecInvalid> =>
  Schema.decodeUnknownEffect(ComponentSpec, { onExcessProperty: "error" })(input).pipe(
    Effect.mapError(
      (error) =>
        new SpecInvalid({
          path: "$",
          message: error.message,
          hint: "Fix the field named in the message; the spec schema is closed and rejects unknown keys.",
        }),
    ),
  );

const isPascalCase = (value: string): boolean => /^[A-Z][A-Za-z0-9]*$/.test(value);
const isCommandName = (value: string): boolean => /^[a-z0-9][a-z0-9-]{0,31}$/.test(value);
const isFieldName = (value: string): boolean => /^[a-z][a-z0-9_]*$/.test(value);

interface Check {
  readonly ok: boolean;
  readonly path: string;
  readonly message: string;
  readonly hint: string;
}

const check = (ok: boolean, path: string, message: string, hint: string): Check => ({
  ok,
  path,
  message,
  hint,
});

const lengthCheck = (path: string, value: string, max: number, label: string): Check =>
  check(
    value.length > 0 && value.length <= max,
    path,
    `${label} must be 1-${max} characters, got ${value.length}.`,
    `Shorten ${label} to ${max} characters or fewer.`,
  );

const unique = (values: ReadonlyArray<string>): boolean => new Set(values).size === values.length;

const metaChecks = (spec: ComponentSpec): ReadonlyArray<Check> => [
  check(
    isPascalCase(spec.name),
    "name",
    `Component name ${JSON.stringify(spec.name)} is not PascalCase.`,
    "Use a name such as Counter, PollResults, or ApprovalCard.",
  ),
  ...(spec.description === undefined
    ? []
    : [lengthCheck("description", spec.description, limits.text, "description")]),
  ...(spec.command === undefined
    ? []
    : [
        check(
          isCommandName(spec.command.name),
          "command.name",
          `Command name ${JSON.stringify(spec.command.name)} is not a valid slash-command name.`,
          "Use 1-32 lowercase letters, digits, or hyphens, starting with a letter or digit.",
        ),
        lengthCheck("command.description", spec.command.description, 100, "command description"),
      ]),
];

const counterChecks = (spec: CounterSpec): ReadonlyArray<Check> => [
  check(
    spec.step === undefined || (Number.isFinite(spec.step) && spec.step !== 0),
    "step",
    "step must be finite and non-zero.",
    "Use a step such as 1, -1, or 5.",
  ),
  ...(spec.label === undefined
    ? []
    : [lengthCheck("label", spec.label, limits.buttonLabel, "label")]),
];

const pollChecks = (spec: PollSpec): ReadonlyArray<Check> => {
  const values = spec.options.map((option) => option.value);
  const max = spec.maxSelections ?? 1;
  return [
    lengthCheck("question", spec.question, limits.text, "question"),
    check(
      spec.options.length >= 2 && spec.options.length <= limits.pollOptions,
      "options",
      `A poll needs 2-${limits.pollOptions} options, got ${spec.options.length}.`,
      `Add or remove options until there are 2-${limits.pollOptions}.`,
    ),
    check(
      unique(values),
      "options",
      "Poll option values must be unique.",
      "Give every option a distinct value.",
    ),
    ...spec.options.flatMap((option, position) => [
      lengthCheck(`options[${position}].value`, option.value, limits.optionValue, "option value"),
      lengthCheck(`options[${position}].label`, option.label, limits.optionLabel, "option label"),
    ]),
    check(
      Number.isInteger(max) && max >= 1 && max <= Math.max(1, spec.options.length),
      "maxSelections",
      `maxSelections must be a whole number from 1 to ${Math.max(1, spec.options.length)}.`,
      "Use 1 for a single-choice poll, or the number of options for a multi-choice poll.",
    ),
  ];
};

const approvalChecks = (spec: ApprovalSpec): ReadonlyArray<Check> => [
  lengthCheck("request", spec.request, limits.text, "request"),
  lengthCheck("approveLabel", spec.approveLabel ?? "Approve", limits.buttonLabel, "approve label"),
  lengthCheck("denyLabel", spec.denyLabel ?? "Deny", limits.buttonLabel, "deny label"),
];

const paginationChecks = (spec: PaginationSpec): ReadonlyArray<Check> => {
  const pageCount = Math.ceil(spec.totalItems / spec.pageSize);
  return [
    check(
      Number.isInteger(spec.pageSize) && spec.pageSize >= 1,
      "pageSize",
      "pageSize must be a whole number of at least 1.",
      "Use a page size such as 5, 10, or 25.",
    ),
    check(
      Number.isInteger(spec.totalItems) && spec.totalItems >= 0,
      "totalItems",
      "totalItems must be a whole number of at least 0.",
      "Use the number of rows the component pages through.",
    ),
    check(
      pageCount <= 1_000,
      "totalItems",
      `The spec describes ${pageCount} pages; the label assumes at most 1000.`,
      "Increase pageSize or reduce totalItems.",
    ),
  ];
};

type TextField = Extract<FormField, { kind: "text" | "paragraph" }>;
type SelectField = Extract<FormField, { kind: "select" }>;

const textFieldChecks = (
  field: TextField,
  path: (name: string) => string,
): ReadonlyArray<Check> => [
  ...(field.placeholder === undefined
    ? []
    : [lengthCheck(path("placeholder"), field.placeholder, limits.placeholder, "placeholder")]),
  check(
    field.maxLength === undefined ||
      (Number.isInteger(field.maxLength) && field.maxLength >= 1 && field.maxLength <= 4_000),
    path("maxLength"),
    "maxLength must be a whole number from 1 to 4000.",
    "Use a limit such as 200.",
  ),
];

const selectFieldChecks = (
  field: SelectField,
  path: (name: string) => string,
): ReadonlyArray<Check> => [
  check(
    field.options.length >= 2 && field.options.length <= limits.selectOptions,
    path("options"),
    `A select field needs 2-${limits.selectOptions} options, got ${field.options.length}.`,
    `Add or remove options until there are 2-${limits.selectOptions}.`,
  ),
  check(
    unique(field.options.map((option) => option.value)),
    path("options"),
    "Select option values must be unique.",
    "Give every option a distinct value.",
  ),
  ...field.options.flatMap((option, optionPosition) => [
    lengthCheck(
      `${path("options")}[${optionPosition}].value`,
      option.value,
      limits.optionValue,
      "option value",
    ),
    lengthCheck(
      `${path("options")}[${optionPosition}].label`,
      option.label,
      limits.optionLabel,
      "option label",
    ),
  ]),
];

const formFieldChecks = (field: FormField, position: number): ReadonlyArray<Check> => {
  const path = (name: string) => `fields[${position}].${name}`;
  const base = [
    check(
      isFieldName(field.name),
      path("name"),
      `Field name ${JSON.stringify(field.name)} is not a lower_snake_case identifier.`,
      "Use a name such as email, full_name, or newsletter.",
    ),
    lengthCheck(path("label"), field.label, limits.fieldLabel, "field label"),
  ];
  return Match.value(field).pipe(
    Match.when({ kind: "text" }, (text) => [...base, ...textFieldChecks(text, path)]),
    Match.when({ kind: "paragraph" }, (paragraph) => [
      ...base,
      ...textFieldChecks(paragraph, path),
    ]),
    Match.when({ kind: "checkbox" }, () => base),
    Match.when({ kind: "select" }, (select) => [...base, ...selectFieldChecks(select, path)]),
    Match.exhaustive,
  );
};

const formChecks = (spec: FormSpec): ReadonlyArray<Check> => [
  lengthCheck("title", spec.title, limits.modalTitle, "modal title"),
  check(
    spec.fields.length >= 1 && spec.fields.length <= limits.modalFields,
    "fields",
    `A Discord modal holds 1-${limits.modalFields} fields, got ${spec.fields.length}.`,
    `Trim the form to ${limits.modalFields} fields or split it into two steps.`,
  ),
  check(
    unique(spec.fields.map((field) => field.name)),
    "fields",
    "Form field names must be unique.",
    "Rename the duplicate field; submitted values are keyed by name.",
  ),
  ...spec.fields.flatMap(formFieldChecks),
  lengthCheck("submitLabel", spec.submitLabel ?? "Submit", limits.buttonLabel, "submit label"),
];

const settingsChecks = (spec: SettingsSpec): ReadonlyArray<Check> => [
  lengthCheck("title", spec.title, limits.text, "title"),
  check(
    spec.toggles.length >= 1 && spec.toggles.length <= limits.settingsToggles,
    "toggles",
    `A settings panel needs 1-${limits.settingsToggles} toggles, got ${spec.toggles.length}.`,
    `Keep between 1 and ${limits.settingsToggles} toggles.`,
  ),
  check(
    unique(spec.toggles.map((toggle) => toggle.key)),
    "toggles",
    "Toggle keys must be unique.",
    "Give every toggle a distinct key.",
  ),
  ...spec.toggles.flatMap((toggle, position) => [
    check(
      isFieldName(toggle.key),
      `toggles[${position}].key`,
      `Toggle key ${JSON.stringify(toggle.key)} is not a lower_snake_case identifier.`,
      "Use a key such as notifications or weekly_digest.",
    ),
    lengthCheck(`toggles[${position}].label`, toggle.label, limits.buttonLabel, "toggle label"),
    ...(toggle.description === undefined
      ? []
      : [
          lengthCheck(
            `toggles[${position}].description`,
            toggle.description,
            limits.fieldDescription,
            "toggle description",
          ),
        ]),
  ]),
];

const isCounter = (spec: ComponentSpec): spec is CounterSpec => spec.pattern === "counter";
const isPoll = (spec: ComponentSpec): spec is PollSpec => spec.pattern === "poll";
const isApproval = (spec: ComponentSpec): spec is ApprovalSpec => spec.pattern === "approval";
const isPagination = (spec: ComponentSpec): spec is PaginationSpec => spec.pattern === "pagination";
const isForm = (spec: ComponentSpec): spec is FormSpec => spec.pattern === "form";
const isSettings = (spec: ComponentSpec): spec is SettingsSpec => spec.pattern === "settings";

const patternChecks = (spec: ComponentSpec): ReadonlyArray<Check> =>
  Match.value(spec).pipe(
    Match.when(isCounter, counterChecks),
    Match.when(isPoll, pollChecks),
    Match.when(isApproval, approvalChecks),
    Match.when(isPagination, paginationChecks),
    Match.when(isForm, formChecks),
    Match.when(isSettings, settingsChecks),
    Match.exhaustive,
  );

/**
 * Semantic validation: platform limits, identifier shapes, and cross-field
 * rules that a structural schema cannot express.
 */
export const validateSpec = (spec: ComponentSpec): Effect.Effect<ComponentSpec, SpecInvalid> =>
  Effect.suspend(() => {
    const violation = [...metaChecks(spec), ...patternChecks(spec)].find((entry) => !entry.ok);
    return violation === undefined
      ? Effect.succeed(spec)
      : Effect.fail(
          new SpecInvalid({
            path: violation.path,
            message: violation.message,
            hint: violation.hint,
          }),
        );
  });
