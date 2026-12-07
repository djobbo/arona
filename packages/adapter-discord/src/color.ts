/** Named accent colors Discord components can use, plus any hex string. */
export const accentColors = {
  Red: 0xed4245,
  Green: 0x57f287,
  Blue: 0x3498db,
  Yellow: 0xfee75c,
  Purple: 0x9b59b6,
  Orange: 0xe67e22,
  Pink: 0xeb459e,
  White: 0xffffff,
  Black: 0x000000,
  Default: 0x000000,
} as const;

export type AccentColor = keyof typeof accentColors;

/** A named accent or any color string the serializer accepts, such as `#57f287`. */
export type DiscordColor = AccentColor | (string & {});

/** Resolves a named accent or a hex color to the integer Discord expects. */
export const resolveDiscordColor = (input: string): number | undefined => {
  if (/^#[0-9a-f]{6}$/i.test(input)) return Number.parseInt(input.slice(1), 16);
  if (/^[0-9a-f]{6}$/i.test(input)) return Number.parseInt(input, 16);
  if (!Object.hasOwn(accentColors, input)) return undefined;
  return accentColors[input as AccentColor];
};
