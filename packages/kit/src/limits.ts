/**
 * Platform limits the kit designs around.
 *
 * Chat platforms cap the number of controls, options and characters in one
 * message. Views in this package clamp text and chunk controls through these
 * helpers instead of discovering a rejection at send time. Values are the
 * documented server limits, with the conservative message-safe subset noted
 * where a platform reserves more room for a modal.
 */

export const platforms = ["discord", "slack"] as const;

export type Platform = (typeof platforms)[number];

export interface PlatformLimits {
  /** Interactive controls one action row or action block may hold. */
  readonly controlsPerGroup: number;
  /** Control groups one message may hold. */
  readonly groupsPerMessage: number;
  /** Options one select menu may hold. */
  readonly optionsPerSelect: number;
  /** Characters of one text display or section. */
  readonly textLength: number;
  /** Characters of one button or option label. */
  readonly labelLength: number;
  /** Characters of one interaction id. */
  readonly interactionIdLength: number;
  /**
   * The library's message-safe cap on repeated rows in one card.
   *
   * A poll, settings panel, wizard or triage card renders one row per item.
   * Twenty keeps a Discord card inside its five action rows and a Slack card
   * inside its 50 blocks once text and controls are added. Components that
   * exceed it render the first twenty with a "not shown" note.
   */
  readonly listItemsPerMessage: number;
}

/**
 * Discord Components V2 message limits.
 *
 * A row holds five buttons or one select, and a message renders five rows in
 * the message-safe subset Arona targets. A text display holds 4000
 * characters, and a custom id holds 100.
 */
export const discordLimits: PlatformLimits = {
  controlsPerGroup: 5,
  groupsPerMessage: 5,
  optionsPerSelect: 25,
  textLength: 4_000,
  labelLength: 80,
  interactionIdLength: 100,
  listItemsPerMessage: 20,
};

/**
 * Slack Block Kit message limits.
 *
 * An Actions block holds 25 elements and a message holds 50 blocks. A section
 * holds 3000 characters, and an action id holds 255.
 */
export const slackLimits: PlatformLimits = {
  controlsPerGroup: 25,
  groupsPerMessage: 5,
  optionsPerSelect: 100,
  textLength: 3_000,
  labelLength: 75,
  interactionIdLength: 255,
  listItemsPerMessage: 20,
};

const byPlatform: Readonly<Record<Platform, PlatformLimits>> = {
  discord: discordLimits,
  slack: slackLimits,
};

/** The limits for one platform. */
export const limitsFor = (platform: Platform): PlatformLimits => byPlatform[platform];

/**
 * Shortens `text` to at most `max` characters.
 *
 * The ellipsis is part of the budget, so the result never exceeds the limit
 * even when a platform counts the marker. `max` below one yields an empty
 * string rather than a negative slice.
 */
export const clampText = (text: string, max: number): string => {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  if (max === 1) return "…";
  return `${text.slice(0, max - 1)}…`;
};

/** Splits `items` into consecutive groups of at most `size`. */
export const chunk = <T>(
  items: ReadonlyArray<T>,
  size: number,
): ReadonlyArray<ReadonlyArray<T>> => {
  if (size <= 0) return items.length === 0 ? [] : [items];
  const groups: Array<ReadonlyArray<T>> = [];
  for (let index = 0; index < items.length; index += size) {
    groups.push(items.slice(index, index + size));
  }
  return groups;
};

/**
 * Keeps `selected` inside the first `max` items.
 *
 * A window that always starts at the beginning would hide the active choice
 * when a select exceeds the platform cap. When the selected item is outside
 * the cap, the last slot is swapped for it, so the rendered menu still tells
 * the user what they picked.
 */
export const withVisibleSelection = <T>(
  items: ReadonlyArray<T>,
  max: number,
  selected: (item: T) => boolean,
): ReadonlyArray<T> => {
  if (items.length <= max) return items;
  if (max <= 0) return [];
  const window = items.slice(0, max);
  if (window.some(selected)) return window;
  const chosen = items.find(selected);
  if (chosen === undefined) return window;
  return [...items.slice(0, max - 1), chosen];
};

/** Clamps a one-based page into `[1, totalPages]`; an empty document is page 0. */
export const clampPage = (page: number, totalPages: number): number => {
  if (totalPages <= 0) return 0;
  const whole = Number.isFinite(page) ? Math.trunc(page) : 1;
  return Math.min(Math.max(whole, 1), totalPages);
};
