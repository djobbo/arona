import { Schema } from "effect";
import type { InspectorEvent } from "./schema";

/** The marker written in place of a secret. */
export const REDACTED = "[REDACTED]";

/** Caller-supplied additions to the built-in redaction rules. */
export interface RedactionPolicy {
  /**
   * Extra field names to redact, case- and separator-insensitive. Names ending
   * in `token`, `secret`, `password`, `apikey`, `privatekey`, `signature`,
   * `credential` or `cookie` are already redacted.
   */
  readonly keys?: ReadonlyArray<string> | undefined;
  /** Replacement text. Defaults to `[REDACTED]`. */
  readonly replacement?: string | undefined;
}

const defaultSensitiveKeys: ReadonlyArray<string> = [
  "authorization",
  "cookie",
  "setcookie",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "password",
  "passwd",
  "secret",
  "clientsecret",
  "apikey",
  "xapikey",
  "privatekey",
  "signature",
  "credential",
  "credentials",
  "sessioncookie",
  "webhook",
  "webhookurl",
];

const sensitiveSuffixes: ReadonlyArray<string> = [
  "token",
  "secret",
  "password",
  "passwd",
  "apikey",
  "privatekey",
  "signature",
  "credential",
  "cookie",
  "authorization",
];

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[\s_-]/g, "");

const isSensitive = (key: string, extra: ReadonlySet<string>): boolean => {
  const normalized = normalizeKey(key);
  return (
    extra.has(normalized) ||
    defaultSensitiveKeys.includes(normalized) ||
    sensitiveSuffixes.some((suffix) => normalized.endsWith(suffix))
  );
};

const privateKeyPattern =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const bearerPattern = /(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const slackTokenPattern = /\bxox[abposr]-[A-Za-z0-9-]{8,}\b/g;
const discordTokenPattern = /\b[MNO][A-Za-z0-9_-]{23,}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}\b/g;
const jwtPattern = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const githubTokenPattern = /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g;
const openaiTokenPattern = /\bsk-[A-Za-z0-9]{16,}\b/g;
const awsKeyPattern = /\bAKIA[0-9A-Z]{16}\b/g;
const querySecretPattern = /([?&](?:token|api_key|apikey|key|secret|signature|password)=)[^&\s]+/gi;

interface CompiledRedaction {
  readonly replacement: string;
  readonly keys: ReadonlySet<string>;
}

const compile = (policy: RedactionPolicy | undefined): CompiledRedaction => ({
  replacement: policy?.replacement ?? REDACTED,
  keys: new Set((policy?.keys ?? []).map(normalizeKey)),
});

const redactTextWith = (text: string, replacement: string): string =>
  text
    .replace(privateKeyPattern, () => replacement)
    .replace(bearerPattern, (_match, prefix: string) => `${prefix}${replacement}`)
    .replace(slackTokenPattern, () => replacement)
    .replace(discordTokenPattern, () => replacement)
    .replace(jwtPattern, () => replacement)
    .replace(githubTokenPattern, () => replacement)
    .replace(openaiTokenPattern, () => replacement)
    .replace(awsKeyPattern, () => replacement)
    .replace(querySecretPattern, (_match, prefix: string) => `${prefix}${replacement}`);

const isJsonObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isJsonArray = Schema.is(Schema.Array(Schema.Json));

const redactJsonWith = (value: Schema.Json, compiled: CompiledRedaction): Schema.Json => {
  if (isJsonArray(value)) return value.map((entry) => redactJsonWith(entry, compiled));
  if (isJsonObject(value)) return redactObjectWith(value, compiled);
  return typeof value === "string" ? redactTextWith(value, compiled.replacement) : value;
};

const redactObjectWith = (
  value: Readonly<Record<string, Schema.Json>>,
  compiled: CompiledRedaction,
): Record<string, Schema.Json> => {
  const output: Record<string, Schema.Json> = {};
  for (const key of Object.keys(value)) {
    const entry = value[key];
    if (entry === undefined) continue;
    output[key] = isSensitive(key, compiled.keys)
      ? compiled.replacement
      : redactJsonWith(entry, compiled);
  }
  return output;
};

const redactEventWith = (event: InspectorEvent, compiled: CompiledRedaction): InspectorEvent => ({
  ...event,
  ...(event.command === undefined
    ? {}
    : { command: redactTextWith(event.command, compiled.replacement) }),
  ...(event.message === undefined
    ? {}
    : { message: redactTextWith(event.message, compiled.replacement) }),
  ...(event.attributes === undefined
    ? {}
    : { attributes: redactObjectWith(event.attributes, compiled) }),
  ...(event.payload === undefined ? {} : { payload: redactJsonWith(event.payload, compiled) }),
});

/** Redacts secret-shaped strings from one text value. */
export const redactText = (text: string, policy?: RedactionPolicy): string =>
  redactTextWith(text, compile(policy).replacement);

/** Redacts sensitive keys and secret-shaped strings in a JSON value. */
export const redactJson = (value: Schema.Json, policy?: RedactionPolicy): Schema.Json =>
  redactJsonWith(value, compile(policy));

/** Redacts one event's message, attributes and payload. */
export const redactEvent = (event: InspectorEvent, policy?: RedactionPolicy): InspectorEvent =>
  redactEventWith(event, compile(policy));

/**
 * Compiles a redaction policy once for hot-path use.
 *
 * The returned function redacts the same fields as {@link redactEvent} without
 * rebuilding the key set on every event.
 */
export const makeRedactor = (
  policy?: RedactionPolicy,
): ((event: InspectorEvent) => InspectorEvent) => {
  const compiled = compile(policy);
  return (event) => redactEventWith(event, compiled);
};
