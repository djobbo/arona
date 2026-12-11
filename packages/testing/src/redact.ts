import { Schema } from "effect";
import { isJsonObject } from "./json";
import type { Timeline, TimelineEvent } from "./recorder";

/**
 * Sensitive keys are matched case-insensitively. A matching key's value is
 * replaced wholesale, whatever its type, so a token nested in an array or an
 * object does not leak through a partial walk.
 */
export const DEFAULT_SENSITIVE_KEYS: ReadonlyArray<string> = [
  "authorization",
  "cookie",
  "password",
  "secret",
  "signature",
  "token",
  "accesstoken",
  "refreshToken",
  "apiKey",
  "apikey",
  "botToken",
  "bottoken",
  "webhook",
  "email",
  "x-signature-ed25519",
];

export interface RedactionOptions {
  /** Extra property names to redact, matched case-insensitively. */
  readonly keys?: ReadonlyArray<string> | undefined;
  /** Exact string values to replace wherever they appear. */
  readonly values?: ReadonlyArray<string> | undefined;
  /** What to put in place of a redacted value. Defaults to `[REDACTED]`. */
  readonly replacement?: string | undefined;
}

const normalizeKey = (key: string): string => key.toLowerCase().replaceAll(/[_-]/g, "");

const redactValue = (
  value: Schema.Json,
  sensitive: ReadonlySet<string>,
  values: ReadonlySet<string>,
  replacement: string,
): Schema.Json => {
  if (typeof value === "string") return values.has(value) ? replacement : value;
  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry, sensitive, values, replacement));
  }
  if (!isJsonObject(value)) return value;
  const out: Record<string, Schema.Json> = {};
  for (const [key, child] of Object.entries(value)) {
    out[key] = sensitive.has(normalizeKey(key))
      ? replacement
      : redactValue(child, sensitive, values, replacement);
  }
  return out;
};

/** Redacts secrets in any JSON payload. */
export const redactJson = (
  value: Schema.Json,
  options: RedactionOptions = {},
): Schema.Json => {
  const sensitive = new Set(
    (options.keys ?? DEFAULT_SENSITIVE_KEYS).map((key) => normalizeKey(key)),
  );
  const values = new Set(options.values ?? []);
  return redactValue(value, sensitive, values, options.replacement ?? "[REDACTED]");
};

const redactEvent = (event: TimelineEvent, options: RedactionOptions): TimelineEvent => {
  switch (event._tag) {
    case "Mount":
      return { ...event, props: redactJson(event.props, options) };
    case "Send":
    case "Edit":
      return { ...event, payload: redactJson(event.payload, options) };
    case "Interaction":
      return { ...event, interaction: redactJson(event.interaction, options) };
    case "Clock":
      return event;
  }
};

/**
 * Redacts a recorded timeline while preserving sequence and timing.
 *
 * Record fixtures before sharing them; platform payloads routinely carry user
 * names, mentions, and tokens from a development bot.
 */
export const redactTimeline = (timeline: Timeline, options: RedactionOptions = {}): Timeline => ({
  version: 1,
  events: timeline.events.map((event) => redactEvent(event, options)),
});
