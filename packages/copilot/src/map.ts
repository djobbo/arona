import { Effect, Match } from "effect";
import { SpecInvalid } from "./errors";
import {
  type ApprovalSpec,
  type ComponentSpec,
  type CounterSpec,
  type FormField,
  type FormSpec,
  type PaginationSpec,
  type PollSpec,
  type SettingsSpec,
  type SpecPattern,
  decodeSpec,
  validateSpec,
} from "./spec";
import { camelCase, clip, pascalCase, quoted, slug } from "./text";

/**
 * The deterministic mapper.
 *
 * A spec goes in, Arona component source comes out. There is no model, no
 * network, and no clock: the same spec always renders the same bytes, so the
 * output can be snapshotted, reviewed, and committed.
 */

/** One component file produced from a spec. */
export interface RenderedComponent {
  readonly name: string;
  readonly pattern: SpecPattern;
  /** Suggested file name, derived from the component name. */
  readonly filename: string;
  /** The complete TypeScript source, including trailing newline. */
  readonly source: string;
  /** Module specifiers the generated file imports. */
  readonly imports: ReadonlyArray<string>;
  /** Arona elements the generated file renders. */
  readonly elements: ReadonlyArray<string>;
  /** Wiring steps that are not part of the component itself. */
  readonly notes: ReadonlyArray<string>;
}

interface Draft {
  readonly elements: ReadonlyArray<string>;
  readonly lines: ReadonlyArray<string>;
  readonly notes: ReadonlyArray<string>;
}

/** Emits a template literal. Segments may contain escaped backticks. */
const template = (
  segments: ReadonlyArray<string>,
  expressions: ReadonlyArray<string> = [],
): string => {
  const parts: string[] = [];
  segments.forEach((segment, index) => {
    parts.push(segment);
    const expression = expressions[index];
    if (expression !== undefined) parts.push("${" + expression + "}");
  });
  return "`" + parts.join("") + "`";
};

/** Escapes user text placed inside a generated template literal. */
const templateText = (value: string): string =>
  value.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");

/** A backslash-escaped backtick, used around a generated interpolation. */
const ESCAPED_BACKTICK = "\\`";

const button = (
  indent: string,
  props: ReadonlyArray<string>,
  label: string,
): ReadonlyArray<string> => [
  `${indent}Button(h, {`,
  ...props.map((prop) => `${indent}  ${prop}`),
  `${indent}  children: [${quoted(label)}],`,
  `${indent}}),`,
];

/** The module generated components import their elements from. */
const PLATFORM_MODULE = "@arona/platform-discord";

/** Oxfmt's print width; generated lines stay at or below it. */
const PRINT_WIDTH = 100;

/** Wraps the platform import exactly as Oxfmt would. */
const importLines = (names: ReadonlyArray<string>): ReadonlyArray<string> => {
  const single = `import { ${names.join(", ")} } from ${quoted(PLATFORM_MODULE)};`;
  return single.length <= PRINT_WIDTH
    ? [single]
    : ["import {", ...names.map((name) => `  ${name},`), `} from ${quoted(PLATFORM_MODULE)};`];
};

/** A `Text` whose content is a conditional, broken like Oxfmt when it is long. */
const textConditional = (
  indent: string,
  condition: string,
  whenTrue: string,
  whenFalse: string,
): ReadonlyArray<string> => {
  const single = `${indent}Text(h, ${condition} ? ${whenTrue} : ${whenFalse}),`;
  return single.length <= PRINT_WIDTH
    ? [single]
    : [
        `${indent}Text(`,
        `${indent}  h,`,
        `${indent}  ${condition} ? ${whenTrue} : ${whenFalse},`,
        `${indent}),`,
      ];
};

const commandLines = (spec: ComponentSpec): ReadonlyArray<string> => {
  if (spec.command === undefined) return [];
  const command = spec.command;
  return [
    "",
    `export const ${camelCase(command.name)} = SlashCommand.make(${quoted(command.name)}, {`,
    `  description: ${quoted(command.description)},`,
    `  component: ${spec.name},`,
    "});",
  ];
};

const finish = (spec: ComponentSpec, draft: Draft): RenderedComponent => {
  const platform = [
    ...new Set([...draft.elements, "component", ...(spec.command ? ["SlashCommand"] : [])]),
  ].sort();
  return {
    name: spec.name,
    pattern: spec.pattern,
    filename: `${slug(spec.name)}.ts`,
    source:
      [
        'import { Schema } from "effect";',
        'import { UiSchema } from "effect/ui";',
        ...importLines(platform),
        "",
        ...draft.lines,
        ...commandLines(spec),
      ].join("\n") + "\n",
    imports: ["effect", "effect/ui", PLATFORM_MODULE],
    elements: draft.elements,
    notes: draft.notes,
  };
};

const heading = (label: string, description: string | undefined): ReadonlyArray<string> => [
  `        Text(h, ${quoted(label)}),`,
  ...(description === undefined ? [] : [`        Text(h, ${quoted(`-# ${description}`)}),`]),
];

const renderCounter = (spec: CounterSpec): Draft => {
  const initial = spec.initial ?? 0;
  const step = spec.step ?? 1;
  const label = spec.label ?? "Counter";
  const incrementLabel = step > 0 ? `+${step}` : `${step}`;
  return {
    elements: ["ActionRow", "Button", "Container", "Text"],
    notes: [
      `Mount ${spec.name} from a SlashCommand or a message mount; the model starts at ${initial} and moves by ${step}.`,
    ],
    lines: [
      `const ${spec.name}Message = UiSchema.TaggedEnum({`,
      "  ClickedIncrement: {},",
      "  ClickedReset: {},",
      "});",
      "",
      `export const ${spec.name} = component({`,
      `  name: ${quoted(spec.name)},`,
      "  model: Schema.Struct({ count: Schema.Finite }),",
      `  message: ${spec.name}Message,`,
      "}).make({",
      `  init: () => ({ count: ${initial} }),`,
      "  update: {",
      `    ClickedIncrement: ($) => $.evolve({ count: (count) => count + ${step} }),`,
      `    ClickedReset: ($) => $.evolve({ count: ${initial} }),`,
      "  },",
      "  view: (h, model) =>",
      "    Container(h, {",
      "      children: [",
      ...heading(label, spec.description),
      `        Text(h, ${template(["Count: \\`", "\\`"], ["model.count"])}),`,
      "        ActionRow(h, {",
      "          children: [",
      ...button(
        "            ",
        ['style: "Primary",', `onClick: ${spec.name}Message.ClickedIncrement(),`],
        incrementLabel,
      ),
      ...button(
        "            ",
        ['style: "Secondary",', `onClick: ${spec.name}Message.ClickedReset(),`],
        "Reset",
      ),
      "          ],",
      "        }),",
      "      ],",
      "    }),",
      "});",
    ],
  };
};

const renderPoll = (spec: PollSpec): Draft => {
  const max = spec.maxSelections ?? 1;
  return {
    elements: ["ActionRow", "Container", "Option", "Select", "Text"],
    notes: [
      `Replace the static option list in ${spec.name} when the poll comes from a query.`,
      "The model stores raw values; render counts from your own tallies if you need them.",
    ],
    lines: [
      `const ${spec.name}Message = UiSchema.TaggedEnum({`,
      "  ChangedVote: { values: Schema.Array(Schema.String) },",
      "});",
      "",
      `export const ${spec.name} = component({`,
      `  name: ${quoted(spec.name)},`,
      "  model: Schema.Struct({ votes: Schema.Array(Schema.String) }),",
      `  message: ${spec.name}Message,`,
      "}).make({",
      "  init: () => ({ votes: [] }),",
      "  update: {",
      `    ChangedVote: ($, message) => $.evolve({ votes: message.values }),`,
      "  },",
      "  view: (h, model) =>",
      "    Container(h, {",
      "      children: [",
      ...heading(spec.question, spec.description),
      ...textConditional(
        "        ",
        "model.votes.length === 0",
        '"No votes yet."',
        template(["Selected: \\`", "\\`"], ['model.votes.join(", ")']),
      ),
      "        ActionRow(h, {",
      "          children: [",
      "            Select(h, {",
      '              placeholder: "Choose an option",',
      "              minValues: 1,",
      `              maxValues: ${max},`,
      `              onChange: (interaction) => ${spec.name}Message.ChangedVote({ values: interaction.values }),`,
      "              children: [",
      ...spec.options.flatMap((option) => [
        "                Option(h, {",
        `                  value: ${quoted(option.value)},`,
        `                  label: ${quoted(clip(option.label, 100))},`,
        `                  selected: model.votes.includes(${quoted(option.value)}),`,
        "                }),",
      ]),
      "              ],",
      "            }),",
      "          ],",
      "        }),",
      "      ],",
      "    }),",
      "});",
    ],
  };
};

const renderApproval = (spec: ApprovalSpec): Draft => {
  const approve = spec.approveLabel ?? "Approve";
  const deny = spec.denyLabel ?? "Deny";
  return {
    elements: ["ActionRow", "Button", "Container", "Text"],
    notes: [
      `The decision lives in ${spec.name}'s model; read it from a query or store to gate the real action.`,
    ],
    lines: [
      `const ${spec.name}Message = UiSchema.TaggedEnum({`,
      "  ClickedApprove: {},",
      "  ClickedDeny: {},",
      "});",
      "",
      `export const ${spec.name} = component({`,
      `  name: ${quoted(spec.name)},`,
      "  model: Schema.Struct({ decision: Schema.String }),",
      `  message: ${spec.name}Message,`,
      "}).make({",
      '  init: () => ({ decision: "" }),',
      "  update: {",
      `    ClickedApprove: ($) => $.evolve({ decision: "approved" }),`,
      `    ClickedDeny: ($) => $.evolve({ decision: "denied" }),`,
      "  },",
      "  view: (h, model) => {",
      '    const pending = model.decision === "";',
      "    return Container(h, {",
      "      children: [",
      ...heading("Approval needed", spec.description),
      `        Text(h, ${quoted(spec.request)}),`,
      ...textConditional(
        "        ",
        "pending",
        '"Awaiting a decision."',
        template(["Decision: \\`", "\\`"], ["model.decision"]),
      ),
      "        ActionRow(h, {",
      "          children: [",
      ...button(
        "            ",
        [
          'style: "Success",',
          "disabled: !pending,",
          `onClick: ${spec.name}Message.ClickedApprove(),`,
        ],
        approve,
      ),
      ...button(
        "            ",
        ['style: "Danger",', "disabled: !pending,", `onClick: ${spec.name}Message.ClickedDeny(),`],
        deny,
      ),
      "          ],",
      "        }),",
      "      ],",
      "    });",
      "  },",
      "});",
    ],
  };
};

const renderPagination = (spec: PaginationSpec): Draft => {
  const itemLabel = spec.itemLabel ?? "item";
  const controls: ReadonlyArray<{
    readonly label: string;
    readonly target: string;
    readonly disabled: string;
  }> = [
    { label: "<<", target: "1", disabled: "model.page <= 1" },
    { label: "<", target: "model.page - 1", disabled: "model.page <= 1" },
    { label: ">", target: "model.page + 1", disabled: "model.page >= pageCount" },
    { label: ">>", target: "pageCount", disabled: "model.page >= pageCount" },
  ];
  return {
    elements: ["ActionRow", "Button", "Container", "Text"],
    notes: [
      `Replace totalItems and pageSize in ${spec.name} with the real query result, then read model.page when loading a page.`,
      "The component owns the page cursor only; it does not fetch page contents.",
    ],
    lines: [
      `const ${spec.name}Message = UiSchema.TaggedEnum({`,
      "  ClickedPage: { page: Schema.Finite },",
      "});",
      "",
      `const totalItems = ${spec.totalItems};`,
      `const pageSize = ${spec.pageSize};`,
      "const pageCount = Math.max(1, Math.ceil(totalItems / pageSize));",
      "",
      `export const ${spec.name} = component({`,
      `  name: ${quoted(spec.name)},`,
      "  model: Schema.Struct({ page: Schema.Finite }),",
      `  message: ${spec.name}Message,`,
      "}).make({",
      "  init: () => ({ page: 1 }),",
      "  update: {",
      "    ClickedPage: ($, message) => $.evolve({ page: Math.max(1, Math.min(pageCount, message.page)) }),",
      "  },",
      "  view: (h, model) =>",
      "    Container(h, {",
      "      children: [",
      ...heading(spec.description ?? "Pagination", undefined),
      `        Text(h, ${template(["Page \\`", "\\` / \\`", "\\`"], ["model.page", "pageCount"])}),`,
      "        ActionRow(h, {",
      "          children: [",
      ...controls.flatMap((control) =>
        button(
          "            ",
          [
            'style: "Secondary",',
            `disabled: ${control.disabled},`,
            `onClick: ${spec.name}Message.ClickedPage({ page: ${control.target} }),`,
          ],
          control.label,
        ),
      ),
      "          ],",
      "        }),",
      `        Text(h, ${quoted(`-# Showing up to ${spec.pageSize} ${itemLabel}s per page.`)}),`,
      "      ],",
      "    }),",
      "});",
    ],
  };
};

const modelType = (field: FormField): string =>
  Match.value(field).pipe(
    Match.when({ kind: "text" }, () => "Schema.String"),
    Match.when({ kind: "paragraph" }, () => "Schema.String"),
    Match.when({ kind: "checkbox" }, () => "Schema.Boolean"),
    Match.when({ kind: "select" }, () => "Schema.String"),
    Match.exhaustive,
  );

const initialValue = (field: FormField): string =>
  Match.value(field).pipe(
    Match.when({ kind: "text" }, () => '""'),
    Match.when({ kind: "paragraph" }, () => '""'),
    Match.when({ kind: "checkbox" }, (checkbox) => (checkbox.defaultChecked ? "true" : "false")),
    Match.when({ kind: "select" }, (select) => quoted(select.options[0]?.value ?? "")),
    Match.exhaustive,
  );

const messageValue = (field: FormField): string =>
  Match.value(field).pipe(
    Match.when({ kind: "text" }, (text) => `message.${text.name}`),
    Match.when({ kind: "paragraph" }, (paragraph) => `message.${paragraph.name}`),
    Match.when({ kind: "checkbox" }, (checkbox) => `message.${checkbox.name}`),
    Match.when({ kind: "select" }, (select) => `message.${select.name}`),
    Match.exhaustive,
  );

const submittedValue = (field: FormField): string =>
  Match.value(field).pipe(
    Match.when({ kind: "text" }, (text) => `payload.values.${text.name} ?? ""`),
    Match.when({ kind: "paragraph" }, (paragraph) => `payload.values.${paragraph.name} ?? ""`),
    Match.when({ kind: "checkbox" }, (checkbox) => `payload.checkboxes.${checkbox.name} ?? false`),
    Match.when({ kind: "select" }, (select) => `payload.radioGroups.${select.name} ?? ""`),
    Match.exhaustive,
  );

const formFieldLines = (field: FormField): ReadonlyArray<string> => {
  const i = "                ";
  const label = `${i}  label: ${quoted(clip(field.label, 45))},`;
  const open = [`${i}Label(h, {`, label, `${i}  children: [`];
  const close = [`${i}  ],`, `${i}}),`];
  return Match.value(field).pipe(
    Match.when({ kind: "text" }, (text) => [
      ...open,
      `${i}    TextInput(h, {`,
      `${i}      name: ${quoted(text.name)},`,
      `${i}      style: "Short",`,
      ...(text.placeholder === undefined
        ? []
        : [`${i}      placeholder: ${quoted(clip(text.placeholder, 150))},`]),
      ...(text.required === undefined ? [] : [`${i}      required: ${text.required},`]),
      ...(text.maxLength === undefined ? [] : [`${i}      maxLength: ${text.maxLength},`]),
      `${i}    }),`,
      ...close,
    ]),
    Match.when({ kind: "paragraph" }, (paragraph) => [
      ...open,
      `${i}    TextInput(h, {`,
      `${i}      name: ${quoted(paragraph.name)},`,
      `${i}      style: "Paragraph",`,
      ...(paragraph.placeholder === undefined
        ? []
        : [`${i}      placeholder: ${quoted(clip(paragraph.placeholder, 150))},`]),
      ...(paragraph.required === undefined ? [] : [`${i}      required: ${paragraph.required},`]),
      ...(paragraph.maxLength === undefined
        ? []
        : [`${i}      maxLength: ${paragraph.maxLength},`]),
      `${i}    }),`,
      ...close,
    ]),
    Match.when({ kind: "checkbox" }, (checkbox) => [
      ...open,
      `${i}    Checkbox(h, {`,
      `${i}      name: ${quoted(checkbox.name)},`,
      ...(checkbox.defaultChecked === undefined
        ? []
        : [`${i}      defaultChecked: ${checkbox.defaultChecked},`]),
      `${i}    }),`,
      ...close,
    ]),
    Match.when({ kind: "select" }, (select) => [
      ...open,
      `${i}    RadioGroup(h, {`,
      `${i}      name: ${quoted(select.name)},`,
      ...(select.required === undefined ? [] : [`${i}      required: ${select.required},`]),
      `${i}      children: [`,
      ...select.options.flatMap((option, position) => [
        `${i}        RadioOption(h, {`,
        `${i}          value: ${quoted(option.value)},`,
        `${i}          label: ${quoted(clip(option.label, 100))},`,
        ...(position === 0 ? [`${i}          selected: true,`] : []),
        `${i}        }),`,
      ]),
      `${i}      ],`,
      `${i}    }),`,
      ...close,
    ]),
    Match.exhaustive,
  );
};

const submittedLines = (field: FormField): ReadonlyArray<string> => [
  "        model.submitted ? Text(h, " +
    template(
      [`${templateText(field.label)}: ${ESCAPED_BACKTICK}`, ESCAPED_BACKTICK],
      [`model.${field.name}`],
    ) +
    ") : false,",
];

const renderForm = (spec: FormSpec): Draft => ({
  elements: [
    "ActionRow",
    "Button",
    "Container",
    "Label",
    "Modal",
    "Text",
    ...(spec.fields.some((field) => field.kind === "text" || field.kind === "paragraph")
      ? ["TextInput"]
      : []),
    ...(spec.fields.some((field) => field.kind === "checkbox") ? ["Checkbox"] : []),
    ...(spec.fields.some((field) => field.kind === "select") ? ["RadioGroup", "RadioOption"] : []),
  ],
  notes: [
    `${spec.name} keeps submitted values in its model; persist them from the message session store if they must survive a restart.`,
    "A Discord modal holds at most five fields and is owned by Discord once shown.",
  ],
  lines: [
    `const ${spec.name}Message = UiSchema.TaggedEnum({`,
    "  ClickedOpen: {},",
    "  SubmittedForm: {",
    ...spec.fields.map((field) => `    ${field.name}: ${modelType(field)},`),
    "  },",
    "});",
    "",
    `export const ${spec.name} = component({`,
    `  name: ${quoted(spec.name)},`,
    "  model: Schema.Struct({",
    "    open: Schema.Boolean,",
    ...spec.fields.map((field) => `    ${field.name}: ${modelType(field)},`),
    "    submitted: Schema.Boolean,",
    "  }),",
    `  message: ${spec.name}Message,`,
    "}).make({",
    "  init: () => ({",
    "    open: false,",
    ...spec.fields.map((field) => `    ${field.name}: ${initialValue(field)},`),
    "    submitted: false,",
    "  }),",
    "  update: {",
    "    ClickedOpen: ($) => $.evolve({ open: true }),",
    "    SubmittedForm: ($, message) =>",
    "      $.evolve({",
    "        open: false,",
    "        submitted: true,",
    ...spec.fields.map((field) => `        ${field.name}: ${messageValue(field)},`),
    "      }),",
    "  },",
    "  view: (h, model) =>",
    "    Container(h, {",
    "      children: [",
    `        Text(h, ${quoted(spec.title)}),`,
    ...(spec.description === undefined
      ? []
      : [`        Text(h, ${quoted(`-# ${spec.description}`)}),`]),
    '        Text(h, model.submitted ? "Response recorded." : "No response yet."),',
    ...spec.fields.flatMap(submittedLines),
    "        ActionRow(h, {",
    "          children: [",
    ...button(
      "            ",
      ['style: "Primary",', `onClick: ${spec.name}Message.ClickedOpen(),`],
      spec.submitLabel ?? "Submit",
    ),
    "          ],",
    "        }),",
    "        model.open",
    "          ? Modal(h, {",
    `              title: ${quoted(clip(spec.title, 45))},`,
    "              onSubmit: (payload) =>",
    `                ${spec.name}Message.SubmittedForm({`,
    ...spec.fields.map((field) => `                  ${field.name}: ${submittedValue(field)},`),
    "                }),",
    "              children: [",
    ...spec.fields.flatMap(formFieldLines),
    "              ],",
    "            })",
    "          : false,",
    "      ],",
    "    }),",
    "});",
  ],
});

interface ToggleVariant {
  readonly key: string;
  readonly variant: string;
}

const toggleVariants = (spec: SettingsSpec): ReadonlyArray<ToggleVariant> => {
  const used = new Set<string>();
  return spec.toggles.map((toggle, position) => {
    const base = `Toggled${pascalCase(toggle.key)}`;
    const variant = used.has(base) ? `${base}${position}` : base;
    used.add(variant);
    return { key: toggle.key, variant };
  });
};

const renderSettings = (spec: SettingsSpec): Draft => {
  const variants = toggleVariants(spec);
  return {
    elements: ["Button", "Container", "Section", "Text"],
    notes: [
      `${spec.name} renders one Section per toggle; add a save button when the toggles must be committed together.`,
      "Toggle labels are static text; keep them short enough for a Discord button.",
    ],
    lines: [
      `const ${spec.name}Message = UiSchema.TaggedEnum({`,
      ...variants.map((entry) => `  ${entry.variant}: {},`),
      "});",
      "",
      `export const ${spec.name} = component({`,
      `  name: ${quoted(spec.name)},`,
      "  model: Schema.Struct({",
      ...spec.toggles.map((toggle) => `    ${toggle.key}: Schema.Boolean,`),
      "  }),",
      `  message: ${spec.name}Message,`,
      "}).make({",
      "  init: () => ({",
      ...spec.toggles.map((toggle) => `    ${toggle.key}: ${toggle.default},`),
      "  }),",
      "  update: {",
      ...variants.map(
        (entry) => `    ${entry.variant}: ($) => $.evolve({ ${entry.key}: (value) => !value }),`,
      ),
      "  },",
      "  view: (h, model) =>",
      "    Container(h, {",
      "      children: [",
      `        Text(h, ${quoted(spec.title)}),`,
      ...(spec.description === undefined
        ? []
        : [`        Text(h, ${quoted(`-# ${spec.description}`)}),`]),
      ...spec.toggles.flatMap((toggle, position) => {
        const variant = variants[position]?.variant ?? `Toggled${pascalCase(toggle.key)}`;
        return [
          "        Section(h, {",
          "          accessory: Button(h, {",
          `            style: model.${toggle.key} ? "Success" : "Secondary",`,
          `            onClick: ${spec.name}Message.${variant}(),`,
          `            children: [model.${toggle.key} ? "On" : "Off"],`,
          "          }),",
          ...(toggle.description === undefined
            ? [`          children: [Text(h, ${quoted(`**${clip(toggle.label, 45)}**`)})],`]
            : [
                "          children: [",
                `            Text(h, ${quoted(`**${clip(toggle.label, 45)}**`)}),`,
                `            Text(h, ${quoted(clip(toggle.description, 100))}),`,
                "          ],",
              ]),
          "        }),",
        ];
      }),
      "      ],",
      "    }),",
      "});",
    ],
  };
};

const isCounter = (spec: ComponentSpec): spec is CounterSpec => spec.pattern === "counter";
const isPoll = (spec: ComponentSpec): spec is PollSpec => spec.pattern === "poll";
const isApproval = (spec: ComponentSpec): spec is ApprovalSpec => spec.pattern === "approval";
const isPagination = (spec: ComponentSpec): spec is PaginationSpec => spec.pattern === "pagination";
const isForm = (spec: ComponentSpec): spec is FormSpec => spec.pattern === "form";

/**
 * Maps a validated spec to component source.
 *
 * Callers that already hold a `ComponentSpec` can use this directly;
 * `renderSpec` additionally decodes and validates untrusted input.
 */
export const mapSpec = (spec: ComponentSpec): RenderedComponent => {
  if (isCounter(spec)) return finish(spec, renderCounter(spec));
  if (isPoll(spec)) return finish(spec, renderPoll(spec));
  if (isApproval(spec)) return finish(spec, renderApproval(spec));
  if (isPagination(spec)) return finish(spec, renderPagination(spec));
  if (isForm(spec)) return finish(spec, renderForm(spec));
  return finish(spec, renderSettings(spec));
};

/**
 * Decodes, validates, and maps untrusted spec input.
 *
 * A structural or semantic failure is a typed `SpecInvalid`; nothing partial is
 * rendered.
 */
export const renderSpec = (input: unknown): Effect.Effect<RenderedComponent, SpecInvalid> =>
  Effect.gen(function* () {
    const spec = yield* decodeSpec(input);
    const valid = yield* validateSpec(spec);
    return mapSpec(valid);
  });
