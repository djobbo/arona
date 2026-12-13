import { makeRedaction, type Redaction, type RedactionPolicy } from "@arona/core";
import type { Schema } from "effect";
import type { InspectorEvent } from "./schema";

export {
  DEFAULT_SENSITIVE_KEYS,
  makeRedaction,
  REDACTED,
  redactJson,
  redactText,
  type Redaction,
  type RedactionPolicy,
} from "@arona/core";

const redactAttributes = (
  attributes: Readonly<Record<string, Schema.Json>>,
  redaction: Redaction,
): Record<string, Schema.Json> => {
  const output: Record<string, Schema.Json> = {};
  for (const key of Object.keys(attributes)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const entry = attributes[key];
    if (entry === undefined) continue;
    Object.defineProperty(output, key, {
      value: redaction.isSensitive(key) ? redaction.replacement : redaction.json(entry),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }

  return output;
};

const redactEventWith = (event: InspectorEvent, redaction: Redaction): InspectorEvent => ({
  ...event,
  ...(event.command === undefined ? {} : { command: redaction.text(event.command) }),
  ...(event.message === undefined ? {} : { message: redaction.text(event.message) }),
  ...(event.attributes === undefined
    ? {}
    : { attributes: redactAttributes(event.attributes, redaction) }),
  ...(event.payload === undefined ? {} : { payload: redaction.json(event.payload) }),
});

/** Redacts one event's message, attributes and payload. */
export const redactEvent = (event: InspectorEvent, policy?: RedactionPolicy): InspectorEvent =>
  redactEventWith(event, makeRedaction(policy));

/**
 * Compiles a redaction policy once for hot-path use.
 *
 * The returned function redacts the same fields as {@link redactEvent} without
 * rebuilding the key set on every event.
 */
export const makeRedactor = (
  policy?: RedactionPolicy,
): ((event: InspectorEvent) => InspectorEvent) => {
  const redaction = makeRedaction(policy);
  return (event) => redactEventWith(event, redaction);
};
