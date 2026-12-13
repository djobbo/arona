import { Schema } from "effect";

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

/**
 * Field names whose values are always redacted.
 *
 * Values are normalized before comparison, so `accessToken`, `access-token`
 * and `accesstoken` match the same entry.
 */
export const DEFAULT_SENSITIVE_KEYS: ReadonlyArray<string> = [
  "authorization",
  "cookie",
  "setcookie",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "bottoken",
  "password",
  "passwd",
  "secret",
  "clientsecret",
  "apikey",
  "xapikey",
  "privatekey",
  "signature",
  "xsignatureed25519",
  "credential",
  "credentials",
  "sessioncookie",
  "webhook",
  "webhookurl",
  "email",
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
  "key",
];

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[\s_-]/g, "");

const keyTokens = (key: string): ReadonlyArray<string> =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);

const matchesSensitiveKey = (key: string, extra: ReadonlySet<string>): boolean => {
  const normalized = normalizeKey(key);
  if (extra.has(normalized) || DEFAULT_SENSITIVE_KEYS.includes(normalized)) return true;
  if (sensitiveSuffixes.some((suffix) => normalized.includes(suffix))) return true;
  return keyTokens(key).some((token) => sensitiveSuffixes.includes(token));
};

const privateKeyPattern =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const bearerPattern = /(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const slackTokenPattern = /\bxox[abposr]-[A-Za-z0-9-]{8,}\b/g;
const telegramTokenPattern = /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g;
const discordTokenPattern = /\b[MNO][A-Za-z0-9_-]{23,}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}\b/g;
const jwtPattern = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const githubTokenPattern = /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g;
const openaiTokenPattern = /\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}\b/g;
const stripeTokenPattern = /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g;
const awsKeyPattern = /\bAKIA[0-9A-Z]{16}\b/g;
const querySecretPattern = /([?&](?:token|api_key|apikey|key|secret|signature|password)=)[^&\s]+/gi;
const assignmentSecretPattern =
  /\b(password|passwd|token|secret|api[_-]?key)\b(\s*[:=]\s*)[^\s,;]+/gi;
const basicAuthPattern = /(Authorization:\s*Basic\s+)[A-Za-z0-9+/=]{8,}/gi;
const slackWebhookPattern = /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g;

const redactTextWith = (text: string, replacement: string): string =>
  text
    .replace(privateKeyPattern, () => replacement)
    .replace(bearerPattern, (_match, prefix: string) => `${prefix}${replacement}`)
    .replace(slackTokenPattern, () => replacement)
    .replace(telegramTokenPattern, () => replacement)
    .replace(discordTokenPattern, () => replacement)
    .replace(jwtPattern, () => replacement)
    .replace(githubTokenPattern, () => replacement)
    .replace(openaiTokenPattern, () => replacement)
    .replace(stripeTokenPattern, () => replacement)
    .replace(awsKeyPattern, () => replacement)
    .replace(basicAuthPattern, (_match, prefix: string) => `${prefix}${replacement}`)
    .replace(slackWebhookPattern, () => replacement)
    .replace(
      assignmentSecretPattern,
      (_match, name: string, separator: string) => `${name}${separator}${replacement}`,
    )
    .replace(querySecretPattern, (_match, prefix: string) => `${prefix}${replacement}`);

const isJsonObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isJsonArray = Schema.is(Schema.Array(Schema.Json));

interface RedactionRules {
  readonly replacement: string;
  readonly text: (text: string) => string;
  readonly isSensitive: (key: string) => boolean;
}

const redactObjectWith = (
  value: Readonly<Record<string, Schema.Json>>,
  rules: RedactionRules,
): Record<string, Schema.Json> => {
  const output: Record<string, Schema.Json> = {};
  for (const key of Object.keys(value)) {
    // A `__proto__` key would mutate the prototype instead of creating an own
    // property; drop it rather than let untrusted JSON define inheritance.
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const entry = value[key];
    if (entry === undefined) continue;
    Object.defineProperty(output, key, {
      value: rules.isSensitive(key) ? rules.replacement : redactJsonWith(entry, rules),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }

  return output;
};

const redactJsonWith = (value: Schema.Json, rules: RedactionRules): Schema.Json => {
  if (isJsonArray(value)) return value.map((entry) => redactJsonWith(entry, rules));
  if (isJsonObject(value)) return redactObjectWith(value, rules);
  return typeof value === "string" ? rules.text(value) : value;
};

/** A compiled redaction policy, reusable across calls. */
export interface Redaction {
  /** The marker written in place of a secret. */
  readonly replacement: string;
  /** Redacts secret-shaped strings from one text value. */
  readonly text: (text: string) => string;
  /** Redacts sensitive keys and secret-shaped strings in a JSON value. */
  readonly json: (value: Schema.Json) => Schema.Json;
  /** Whether a field name carries a secret. */
  readonly isSensitive: (key: string) => boolean;
}

/** Compiles a redaction policy once for hot-path use. */
export const makeRedaction = (policy?: RedactionPolicy): Redaction => {
  const replacement = policy?.replacement ?? REDACTED;
  const extraKeys = new Set((policy?.keys ?? []).map(normalizeKey));
  const text = (value: string): string => redactTextWith(value, replacement);
  const isSensitive = (key: string): boolean => matchesSensitiveKey(key, extraKeys);
  const json = (value: Schema.Json): Schema.Json =>
    redactJsonWith(value, { replacement, text, isSensitive });

  return { replacement, text, json, isSensitive };
};

/** Redacts secret-shaped strings from one text value. */
export const redactText = (text: string, policy?: RedactionPolicy): string =>
  makeRedaction(policy).text(text);

/** Redacts sensitive keys and secret-shaped strings in a JSON value. */
export const redactJson = (value: Schema.Json, policy?: RedactionPolicy): Schema.Json =>
  makeRedaction(policy).json(value);
