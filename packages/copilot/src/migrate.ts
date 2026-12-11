import { Effect, Option, Schema } from "effect";
import { SketchUnsupported, type SpecInvalid } from "./errors";
import { type RenderedComponent, mapSpec } from "./map";
import {
  ComponentSpec,
  type FormField,
  type SpecPattern,
  SpecPattern as SpecPatternSchema,
  validateSpec,
} from "./spec";
import { pascalCase, slug } from "./text";

/**
 * Migrates a discord.js or Bolt handler sketch to an Arona component.
 *
 * The migration is a deterministic pattern match over the sketch text, not a
 * parser and not a model. It recognises the handler shapes Arona has
 * components for and refuses anything else with the signals it did understand.
 * When it recognises a shape, it builds a normal authoring spec and renders it
 * through the same deterministic mapper as every other spec.
 */

export const Framework = Schema.Literals(["discord.js", "bolt"]);
export type Framework = Schema.Schema.Type<typeof Framework>;

export const MigrateInput = Schema.Struct({
  framework: Framework,
  /** The handler source or a faithful sketch of it. */
  sketch: Schema.String,
  /** Overrides the component name derived from the sketch. */
  name: Schema.optional(Schema.String),
});
export type MigrateInput = Schema.Schema.Type<typeof MigrateInput>;

export const MigrateOutput = Schema.Struct({
  framework: Framework,
  pattern: SpecPatternSchema,
  spec: ComponentSpec,
  code: Schema.String,
  notes: Schema.Array(Schema.String),
  /** Signals the migration saw but did not translate. */
  unmapped: Schema.Array(Schema.String),
});
export type MigrateOutput = Schema.Schema.Type<typeof MigrateOutput>;

const firstString = (source: string, pattern: RegExp): string | undefined =>
  pattern.exec(source)?.[1];

const allStrings = (source: string, pattern: RegExp): ReadonlyArray<string> =>
  [...source.matchAll(pattern)]
    .map((match) => match[1])
    .filter((value): value is string => value !== undefined && value.length > 0);

const has = (source: string, pattern: RegExp): boolean => pattern.test(source);

const customIds = (source: string): ReadonlyArray<string> =>
  [
    ...allStrings(source, /custom_?[iI]d\s*(?:===|!==|==|!=|=|:)\s*"([^"]+)"/g),
    ...allStrings(source, /\.setCustomId\(\s*"([^"]+)"/g),
  ].filter((value, index, all) => all.indexOf(value) === index);

const commandOf = (framework: Framework, source: string): string | undefined =>
  framework === "bolt"
    ? firstString(source, /app\.command\(\s*"\/([^"]+)"/)
    : firstString(source, /\.setName\(\s*"([^"]+)"/);

const descriptionOf = (framework: Framework, source: string): string | undefined =>
  framework === "bolt"
    ? firstString(source, /description\s*:\s*"([^"]+)"/)
    : firstString(source, /\.setDescription\(\s*"([^"]+)"/);

const contentOf = (source: string): string | undefined =>
  firstString(source, /(?:content|text)\s*[:=]\s*"([^"]+)"/) ??
  firstString(source, /\.(?:setContent|setTitle|reply|respond)\(\s*"([^"]+)"/) ??
  firstString(source, /\brespond\(\s*\{\s*text\s*:\s*"([^"]+)"/);

const notesAboutSketch = (source: string): ReadonlyArray<string> => {
  const signals: ReadonlyArray<{ readonly label: string; readonly pattern: RegExp }> = [
    { label: "permission checks", pattern: /hasPermission|userPermissions|requiredPermissions/ },
    { label: "deferred replies", pattern: /deferReply|deferUpdate|ack\(\)/ },
    { label: "ephemeral replies", pattern: /ephemeral/ },
    { label: "embeds", pattern: /EmbedBuilder|\bembed(s)?\b/ },
    { label: "guild or member lookups", pattern: /guild\.members|\.member\b|guild_id/ },
  ];
  return signals.flatMap((signal) =>
    has(source, signal.pattern) ? [`Not migrated: ${signal.label}.`] : [],
  );
};

const sanitizeFieldName = (value: string): string => {
  const underscored = slug(value).replace(/-/g, "_");
  return /^[a-z]/.test(underscored) ? underscored : `field_${underscored}`;
};

/** `deploy:approve` becomes `Approve`; `approve` stays `Approve`. */
const idLabel = (value: string): string => {
  const segments = value.split(/[:._-]/).filter((segment) => segment.length > 0);
  return pascalCase(segments[segments.length - 1] ?? value);
};

const optionPairs = (
  source: string,
): ReadonlyArray<{ readonly value: string; readonly label: string }> => {
  const labelThenValue = [
    ...source.matchAll(/setLabel\(\s*"([^"]+)"\s*\)([\s\S]{0,160}?)setValue\(\s*"([^"]+)"\s*\)/g),
  ].map((match) => ({ label: match[1] ?? "", value: match[3] ?? "" }));
  if (labelThenValue.length > 0) return labelThenValue;
  return [
    ...source.matchAll(/setValue\(\s*"([^"]+)"\s*\)([\s\S]{0,160}?)setLabel\(\s*"([^"]+)"\s*\)/g),
  ].map((match) => ({ value: match[1] ?? "", label: match[3] ?? "" }));
};

const textInputFields = (source: string): ReadonlyArray<FormField> => {
  const blocks = [...source.matchAll(/new TextInputBuilder\(\)([\s\S]*?)(?=new \w+Builder\(\)|$)/g)]
    .map((match) => match[1] ?? "")
    .filter((block) => block.trim().length > 0);
  return blocks.map((block) => {
    const label = firstString(block, /setLabel\(\s*"([^"]+)"/) ?? "Field";
    const customId = firstString(block, /setCustomId\(\s*"([^"]+)"/);
    const required = has(block, /setRequired\(\s*true\s*\)/);
    const maxLength = firstString(block, /setMaxLength\(\s*(\d+)\s*\)/);
    const paragraph = has(block, /setStyle\(\s*TextInputStyle\.Paragraph\s*\)/);
    const base = {
      name: sanitizeFieldName(customId ?? label),
      label,
      ...(required ? { required } : {}),
      ...(maxLength === undefined ? {} : { maxLength: Number(maxLength) }),
    };
    return (
      paragraph ? { kind: "paragraph", ...base } : { kind: "text", ...base }
    ) satisfies FormField;
  });
};

interface Detected {
  readonly pattern: SpecPattern;
  readonly spec: ComponentSpec;
  readonly unmapped: ReadonlyArray<string>;
  readonly notes: ReadonlyArray<string>;
}

const componentName = (
  input: MigrateInput,
  command: string | undefined,
  fallback: string,
): string => input.name ?? (command === undefined ? fallback : pascalCase(command));

const detectDiscord = (input: MigrateInput): Option.Option<Detected> => {
  const source = input.sketch;
  const command = commandOf("discord.js", source);
  const description = descriptionOf("discord.js", source);
  const ids = customIds(source);
  const unmapped = notesAboutSketch(source);
  const name = componentName(input, command, "MigratedComponent");

  const hasModal = has(source, /ModalBuilder/);
  const fields = textInputFields(source);

  if (hasModal && fields.length > 0) {
    const spec: ComponentSpec = {
      pattern: "form",
      name,
      title: firstString(source, /\.setTitle\(\s*"([^"]+)"/) ?? description ?? command ?? "Form",
      ...(description === undefined ? {} : { description }),
      fields,
      ...(command === undefined
        ? {}
        : { command: { name: command, description: description ?? "Migrated form" } }),
    };
    return Option.some({
      pattern: "form",
      spec,
      unmapped: [...unmapped, "Modal custom ids and per-field styles beyond Short/Paragraph."],
      notes: [
        "Check the label and field list; the sketch parser reads builders, not runtime data.",
      ],
    });
  }

  const isSelect = has(source, /StringSelectMenu|isStringSelectMenu/);
  const options = optionPairs(source);
  if (isSelect && options.length >= 2) {
    const maxSelections = firstString(source, /setMaxValues\(\s*(\d+)\s*\)/);
    const spec: ComponentSpec = {
      pattern: "poll",
      name,
      question:
        firstString(source, /setPlaceholder\(\s*"([^"]+)"/) ??
        description ??
        contentOf(source) ??
        command ??
        "Which option?",
      ...(description === undefined ? {} : { description }),
      options,
      ...(maxSelections === undefined ? {} : { maxSelections: Number(maxSelections) }),
      ...(command === undefined
        ? {}
        : { command: { name: command, description: description ?? "Migrated poll" } }),
    };
    return Option.some({
      pattern: "poll",
      spec,
      unmapped: [...unmapped, "Vote tallies and result rendering."],
      notes: ["Option values come from the select builder; verify their order."],
    });
  }

  const idsOf = (pattern: RegExp): string | undefined => ids.find((id) => pattern.test(id));
  const approveId = idsOf(/approve|accept|confirm|^yes$/i);
  const denyId = idsOf(/deny|reject|cancel|^no$/i);
  if (approveId !== undefined && denyId !== undefined) {
    const spec: ComponentSpec = {
      pattern: "approval",
      name,
      ...(description === undefined ? {} : { description }),
      request: description ?? "Approve this request?",
      approveLabel: idLabel(approveId),
      denyLabel: idLabel(denyId),
      ...(command === undefined
        ? {}
        : { command: { name: command, description: description ?? "Migrated approval" } }),
    };
    return Option.some({
      pattern: "approval",
      spec,
      unmapped: [
        ...unmapped,
        "Who may approve, and what happens after a decision.",
        "Reply text and follow-up edits after the click.",
      ],
      notes: ["Gate the real action on the component's decision model, not on the reply."],
    });
  }

  const previousId = idsOf(/prev|back/i);
  const nextId = idsOf(/next|forward/i);
  if (previousId !== undefined && nextId !== undefined) {
    const spec: ComponentSpec = {
      pattern: "pagination",
      name,
      ...(description === undefined ? {} : { description }),
      pageSize: 10,
      totalItems: 100,
      ...(command === undefined
        ? {}
        : { command: { name: command, description: description ?? "Migrated pagination" } }),
    };
    return Option.some({
      pattern: "pagination",
      spec,
      unmapped: [...unmapped, "Page size and total item count; the sketch does not carry them."],
      notes: [
        "Replace totalItems and pageSize with your query; the defaults describe ten pages of ten.",
      ],
    });
  }

  const incrementId = idsOf(/increment|inc|plus|add|up/i);
  if (incrementId !== undefined || has(source, /isButton\(\)[\s\S]*count/i)) {
    const spec: ComponentSpec = {
      pattern: "counter",
      name,
      ...(description === undefined ? {} : { description }),
      label: description ?? "Counter",
      initial: 0,
      step: 1,
      ...(command === undefined
        ? {}
        : { command: { name: command, description: description ?? "Migrated counter" } }),
    };
    return Option.some({
      pattern: "counter",
      spec,
      unmapped: [
        ...unmapped,
        "Persisted counts; the sketch keeps the count in the component model.",
      ],
      notes: ["Wire a session store if the count must survive a restart."],
    });
  }

  return Option.none();
};

const detectBolt = (input: MigrateInput): Option.Option<Detected> => {
  const source = input.sketch;
  const command = commandOf("bolt", source);
  const description = descriptionOf("bolt", source);
  const ids = [...allStrings(source, /app\.action\(\s*"([^"]+)"/g)];
  const unmapped = notesAboutSketch(source);
  const name = componentName(input, command, "MigratedComponent");
  const request = contentOf(source);
  const idsOf = (pattern: RegExp): string | undefined => ids.find((id) => pattern.test(id));

  if (has(source, /app\.view\(/)) {
    return Option.none();
  }

  const approveId = idsOf(/approve|accept|confirm|^yes$/i);
  const denyId = idsOf(/deny|reject|cancel|^no$/i);
  if (approveId !== undefined && denyId !== undefined) {
    const spec: ComponentSpec = {
      pattern: "approval",
      name,
      ...(description === undefined ? {} : { description }),
      request: request ?? description ?? "Approve this request?",
      approveLabel: idLabel(approveId),
      denyLabel: idLabel(denyId),
      ...(command === undefined
        ? {}
        : { command: { name: command, description: description ?? "Migrated approval" } }),
    };
    return Option.some({
      pattern: "approval",
      spec,
      unmapped: [...unmapped, "Bolt middleware, authorisation, and response_url follow-ups."],
      notes: ["Two app.action handlers became one component with two buttons."],
    });
  }

  const incrementId = idsOf(/increment|inc|plus|add/i);
  if (incrementId !== undefined) {
    const spec: ComponentSpec = {
      pattern: "counter",
      name,
      ...(description === undefined ? {} : { description }),
      label: description ?? "Counter",
      initial: 0,
      step: 1,
      ...(command === undefined
        ? {}
        : { command: { name: command, description: description ?? "Migrated counter" } }),
    };
    return Option.some({
      pattern: "counter",
      spec,
      unmapped: [...unmapped, "Block Kit block ids and persisted counts."],
      notes: ["The component replaces the app.action handler and the message it edited."],
    });
  }

  return Option.none();
};

const hints = (framework: Framework): ReadonlyArray<string> =>
  framework === "bolt"
    ? [
        "Recognised Bolt shapes: /command with app.action approve+deny, or an increment action.",
        "app.view modals are not migrated; build them with the form spec instead.",
      ]
    : [
        "Recognised discord.js shapes: ModalBuilder + TextInputBuilder (form), StringSelectMenu (poll), approve+deny custom ids (approval), prev+next ids (pagination), increment ids (counter).",
        "Use interaction.reply/update and builder calls; arbitrary handler logic is not translated.",
      ];

/**
 * Detects a supported sketch, validates the derived spec, and renders it.
 *
 * Returns `SketchUnsupported` when no shape matches and `SpecInvalid` when the
 * sketch matched but produced an invalid spec, such as a form with six fields.
 */
export const migrateSketch = (
  input: MigrateInput,
): Effect.Effect<MigrateOutput, SketchUnsupported | SpecInvalid> =>
  Effect.gen(function* () {
    const detected = input.framework === "bolt" ? detectBolt(input) : detectDiscord(input);
    if (Option.isNone(detected)) {
      return yield* new SketchUnsupported({
        framework: input.framework,
        message: `The ${input.framework} sketch does not match a supported handler shape.`,
        hints: hints(input.framework),
      });
    }
    const valid = yield* validateSpec(detected.value.spec);
    const rendered: RenderedComponent = mapSpec(valid);
    return {
      framework: input.framework,
      pattern: detected.value.pattern,
      spec: valid,
      code: rendered.source,
      notes: [...detected.value.notes, ...rendered.notes],
      unmapped: detected.value.unmapped,
    };
  });
