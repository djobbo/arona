import { Predicate } from "effect";
import type { Control, ControlKind } from "./protocol";

interface RawControl {
  readonly id: string;
  readonly label: string;
  readonly kind: ControlKind;
  readonly disabled: boolean;
}

const discordSelectTypes: ReadonlySet<number> = new Set([3, 5, 6, 7, 8]);

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

const discordLabel = (component: Readonly<Record<string, unknown>>): string => {
  const label = textOf(component["label"]) || textOf(component["placeholder"]);
  if (label !== "") return label;
  const emoji = component["emoji"];
  if (Predicate.isObject(emoji)) {
    const name = textOf(emoji["name"]);
    if (name !== "") return name;
  }
  return "control";
};

const slackLabel = (element: Readonly<Record<string, unknown>>): string => {
  const text = element["text"];
  if (Predicate.isObject(text)) {
    const label = textOf(text["text"]);
    if (label !== "") return label;
  }
  return textOf(element["value"]) || "control";
};

const walk = (value: unknown, visit: (record: Readonly<Record<string, unknown>>) => void): void => {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit);
    return;
  }
  if (!Predicate.isObject(value)) return;
  visit(value);
  for (const child of Object.values(value)) walk(child, visit);
};

const toControls = (raw: ReadonlyArray<RawControl>): ReadonlyArray<Control> => {
  const seen = new Set<string>();
  const controls: Array<Control> = [];
  for (const control of raw) {
    if (seen.has(control.id)) continue;
    seen.add(control.id);
    controls.push({ index: controls.length, ...control });
  }
  return controls;
};

/**
 * Finds the controls a Discord payload exposes and the host actually routes.
 *
 * Components V2 nests actions in rows, sections and containers, so the scan is
 * structural rather than positional. Ids the host does not route are dropped,
 * which keeps the inspector from offering a control that cannot dispatch.
 */
export const controlsFromDiscord = (
  payload: unknown,
  routed: ReadonlySet<string>,
): ReadonlyArray<Control> => {
  const raw: Array<RawControl> = [];
  walk(payload, (component) => {
    const id = textOf(component["custom_id"]);
    if (id === "" || !routed.has(id)) return;
    const type = component["type"];
    const kind: ControlKind =
      type === 2
        ? "button"
        : typeof type === "number" && discordSelectTypes.has(type)
          ? "select"
          : "other";
    raw.push({
      id,
      label: discordLabel(component),
      kind,
      disabled: component["disabled"] === true,
    });
  });
  return toControls(raw);
};

/**
 * Finds the Block Kit buttons a Slack payload exposes and the host routes.
 *
 * Slack only makes `action_id`-bearing elements interactive, so the scan keys
 * on that field and keeps sections, context and dividers out of the list.
 */
export const controlsFromSlack = (
  payload: unknown,
  routed: ReadonlySet<string>,
): ReadonlyArray<Control> => {
  const raw: Array<RawControl> = [];
  walk(payload, (element) => {
    const id = textOf(element["action_id"]);
    if (id === "" || !routed.has(id)) return;
    raw.push({
      id,
      label: slackLabel(element),
      kind: element["type"] === "button" ? "button" : "other",
      disabled: element["disabled"] === true,
    });
  });
  return toControls(raw);
};
