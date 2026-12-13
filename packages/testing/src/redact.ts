import { makeRedaction, type Redaction } from "@arona/core";
import { Match, type Schema } from "effect";
import { isJsonObject } from "./json";
import type { Timeline, TimelineEvent } from "./recorder";

export { DEFAULT_SENSITIVE_KEYS } from "@arona/core";

export interface RedactionOptions {
  /** Extra property names to redact, matched case-insensitively. */
  readonly keys?: ReadonlyArray<string> | undefined;
  /** Exact string values to replace wherever they appear. */
  readonly values?: ReadonlyArray<string> | undefined;
  /** What to put in place of a redacted value. Defaults to `[REDACTED]`. */
  readonly replacement?: string | undefined;
}

interface CompiledRedaction {
  readonly redaction: Redaction;
  readonly values: ReadonlySet<string>;
}

const compile = (options: RedactionOptions): CompiledRedaction => ({
  redaction: makeRedaction(options),
  values: new Set(options.values ?? []),
});

const redactExactValues = (
  value: Schema.Json,
  values: ReadonlySet<string>,
  replacement: string,
): Schema.Json => {
  if (typeof value === "string") return values.has(value) ? replacement : value;
  if (Array.isArray(value)) {
    return value.map((entry) => redactExactValues(entry, values, replacement));
  }
  if (!isJsonObject(value)) return value;
  const output: Record<string, Schema.Json> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    Object.defineProperty(output, key, {
      value: redactExactValues(child, values, replacement),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }

  return output;
};

const redactValue = (value: Schema.Json, compiled: CompiledRedaction): Schema.Json =>
  compiled.redaction.json(
    redactExactValues(value, compiled.values, compiled.redaction.replacement),
  );

/** Redacts secrets in any JSON payload. */
export const redactJson = (value: Schema.Json, options: RedactionOptions = {}): Schema.Json =>
  redactValue(value, compile(options));

const redactEvent = (event: TimelineEvent, compiled: CompiledRedaction): TimelineEvent =>
  Match.value(event).pipe(
    Match.tagsExhaustive({
      Mount: (mount) => ({ ...mount, props: redactValue(mount.props, compiled) }),
      Send: (send) => ({ ...send, payload: redactValue(send.payload, compiled) }),
      Edit: (edit) => ({ ...edit, payload: redactValue(edit.payload, compiled) }),
      Interaction: (interaction) => ({
        ...interaction,
        interaction: redactValue(interaction.interaction, compiled),
      }),
      Clock: (clock) => clock,
    }),
  );

/**
 * Redacts a recorded timeline while preserving sequence and timing.
 *
 * Record fixtures before sharing them; platform payloads routinely carry user
 * names, mentions, and tokens from a development bot.
 */
export const redactTimeline = (timeline: Timeline, options: RedactionOptions = {}): Timeline => {
  const compiled = compile(options);
  return { version: 1, events: timeline.events.map((event) => redactEvent(event, compiled)) };
};
