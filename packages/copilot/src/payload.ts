import { Effect, Schema } from "effect";
import { PayloadUnsupported } from "./errors";
import { Platform } from "./tree";

/**
 * Explains a serialized platform payload.
 *
 * Accepts Discord component JSON or a Slack Block Kit block list and returns a
 * flat description: what is in it, which interactive ids it carries, and which
 * shapes the platform will reject.
 */

export const ExplainPayloadInput = Schema.Struct({
  platform: Platform,
  payload: Schema.Json,
});
export type ExplainPayloadInput = Schema.Schema.Type<typeof ExplainPayloadInput>;

export const PayloadCount = Schema.Struct({
  kind: Schema.String,
  count: Schema.Finite,
});
export type PayloadCount = Schema.Schema.Type<typeof PayloadCount>;

export const InteractiveRef = Schema.Struct({
  kind: Schema.String,
  id: Schema.String,
  label: Schema.String,
});
export type InteractiveRef = Schema.Schema.Type<typeof InteractiveRef>;

export const ExplainPayloadOutput = Schema.Struct({
  platform: Platform,
  summary: Schema.String,
  nodeCount: Schema.Finite,
  counts: Schema.Array(PayloadCount),
  interactive: Schema.Array(InteractiveRef),
  warnings: Schema.Array(Schema.String),
});
export type ExplainPayloadOutput = Schema.Schema.Type<typeof ExplainPayloadOutput>;

const MAX_NODES = 5_000;
const MAX_DEPTH = 32;
const MAX_TEXT = 4_000;

const discordKinds: Readonly<Record<number, string>> = {
  1: "action row",
  2: "button",
  3: "string select",
  4: "text input",
  5: "user select",
  6: "role select",
  7: "mentionable select",
  8: "channel select",
  9: "section",
  10: "text display",
  11: "thumbnail",
  12: "media gallery",
  13: "file",
  14: "separator",
  17: "container",
  18: "label",
  19: "file upload",
  21: "radio group",
  22: "checkbox group",
  23: "checkbox",
};

const isObject = Schema.is(Schema.JsonObject);
const isArray = Schema.is(Schema.Array(Schema.Json));

const kindOf = (platform: Platform, value: Schema.JsonObject): string | undefined => {
  const type = value["type"];
  if (platform === "discord") {
    if (typeof type === "number") return discordKinds[type] ?? `component type ${type}`;
    return undefined;
  }
  if (typeof type === "string") return type;
  return undefined;
};

const stringField = (value: Schema.JsonObject, name: string): string | undefined => {
  const field = value[name];
  return typeof field === "string" ? field : undefined;
};

const buttonLabel = (value: Schema.JsonObject): string => {
  const direct = stringField(value, "label");
  if (direct !== undefined) return direct;
  const text = value["text"];
  if (typeof text === "string") return text;
  if (isObject(text)) {
    const content = stringField(text, "text");
    if (content !== undefined) return content;
  }
  const content = stringField(value, "content");
  return content ?? "";
};

const clip = (value: string, limit: number): string =>
  value.length <= limit ? value : `${value.slice(0, limit)}...`;

interface Mutable {
  readonly platform: Platform;
  readonly counts: Map<string, number>;
  readonly interactive: InteractiveRef[];
  readonly ids: Map<string, number>;
  readonly warnings: string[];
  nodes: number;
  stopped: boolean;
}

const warn = (state: Mutable, message: string): void => {
  if (state.warnings.includes(message)) return;
  state.warnings.push(message);
};

const record = (state: Mutable, kind: string, value: Schema.JsonObject): void => {
  state.counts.set(kind, (state.counts.get(kind) ?? 0) + 1);
  const id = stringField(value, "custom_id") ?? stringField(value, "action_id");
  if (id !== undefined && id.length > 0) {
    state.ids.set(id, (state.ids.get(id) ?? 0) + 1);
    state.interactive.push({ kind, id, label: clip(buttonLabel(value), 60) });
    if ((state.ids.get(id) ?? 0) > 1) {
      warn(state, `Custom id ${JSON.stringify(id)} appears more than once; routing is ambiguous.`);
    }
  }
  if (kind === "button" && id === undefined && stringField(value, "url") === undefined) {
    warn(state, "A button has neither a custom id nor a url, so a click cannot be routed.");
  }
  if (kind === "text display") {
    const content = stringField(value, "content") ?? "";
    if (content.length > MAX_TEXT) {
      warn(state, `A text display is ${content.length} characters; Discord allows ${MAX_TEXT}.`);
    }
  }
  const components = value["components"];
  if (kind === "action row" && isArray(components) && components.length > 5) {
    warn(state, `An action row has ${components.length} components; Discord allows 5.`);
  }
  if (kind === "section" && isArray(components) && components.length === 0) {
    warn(state, "A section has no components; it renders nothing.");
  }
  if (kind === "container" && isArray(components) && components.length === 0) {
    warn(state, "A container has no components; it renders nothing.");
  }
};

const walk = (state: Mutable, value: Schema.Json, depth: number): void => {
  if (state.stopped) return;
  if (depth > MAX_DEPTH) {
    state.stopped = true;
    warn(state, `The payload nests deeper than ${MAX_DEPTH} levels; explanation stopped.`);
    return;
  }
  if (isArray(value)) {
    for (const item of value) walk(state, item, depth + 1);
    return;
  }
  if (!isObject(value)) return;

  state.nodes += 1;
  if (state.nodes > MAX_NODES) {
    state.stopped = true;
    warn(state, `The payload has more than ${MAX_NODES} nodes; explanation stopped.`);
    return;
  }

  const kind = kindOf(state.platform, value);
  if (kind !== undefined) record(state, kind, value);

  for (const child of Object.values(value)) {
    if (isArray(child) || isObject(child)) walk(state, child, depth + 1);
  }
};

const plural = (kind: string, count: number): string => `${kind}${count === 1 ? "" : "s"}`;

const summarize = (platform: Platform, counts: ReadonlyArray<PayloadCount>): string => {
  if (counts.length === 0) {
    return `No ${platform === "discord" ? "Discord components" : "Slack blocks"} were found in this payload.`;
  }
  const total = counts.reduce((sum, entry) => sum + entry.count, 0);
  const detail = counts
    .slice(0, 5)
    .map((entry) => `${entry.count} ${plural(entry.kind, entry.count)}`)
    .join(", ");
  const more = counts.length > 5 ? `, and ${counts.length - 5} other kinds` : "";
  return `${total} ${platform === "discord" ? "Discord component" : "Slack block"}${total === 1 ? "" : "s"}${detail.length > 0 ? `: ${detail}${more}` : ""}.`;
};

/**
 * Explains a payload. A payload that is neither an object nor an array is a
 * typed `PayloadUnsupported` rather than an empty explanation.
 */
export const explainPayload = (
  input: ExplainPayloadInput,
): Effect.Effect<ExplainPayloadOutput, PayloadUnsupported> =>
  Effect.suspend(() => {
    if (!isObject(input.payload) && !isArray(input.payload)) {
      return Effect.fail(
        new PayloadUnsupported({
          platform: input.platform,
          message:
            "Expected a JSON object or array. Paste the components payload, not its string form.",
        }),
      );
    }
    const state: Mutable = {
      platform: input.platform,
      counts: new Map(),
      interactive: [],
      ids: new Map(),
      warnings: [],
      nodes: 0,
      stopped: false,
    };
    walk(state, input.payload, 0);
    const counts = [...state.counts.entries()]
      .map(([kind, count]) => ({ kind, count }))
      .sort((left, right) => {
        if (right.count !== left.count) return right.count - left.count;
        return left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : 0;
      });
    return Effect.succeed({
      platform: input.platform,
      summary: summarize(input.platform, counts),
      nodeCount: state.nodes,
      counts,
      interactive: state.interactive,
      warnings: state.warnings,
    });
  });
