import type { AccentColor } from "@arona/platform-discord";

const statusEmojis: Record<string, string> = {
  Alive: "🙂",
  Dead: "💀",
  unknown: "❓",
};

/** Emoji shown beside a character in the picker. */
export const statusEmoji = (status: string): string => statusEmojis[status] ?? "❔";

/** Container accent for a character's life status. */
export const statusColor = (status: string): AccentColor => {
  switch (status) {
    case "Alive":
      return "Green";
    case "Dead":
      return "Red";
    default:
      return "Default";
  }
};
