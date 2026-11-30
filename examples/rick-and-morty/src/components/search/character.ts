import {
  ActionRow,
  Container,
  Option,
  Section,
  Select,
  Text,
  Thumbnail,
  type H,
} from "@arona/platform-discord";
import type { Character } from "../../queries/characters";
import { statusColor, statusEmoji } from "./status";

/** The selected character, or the empty state when the page has none. */
export const CharacterCard = <Msg>(h: H<Msg>, character: Character | undefined) =>
  character
    ? Container(h, {
        props: { accentColor: statusColor(character.status) },
        children: [
          Section(h, {
            accessory: Thumbnail(h, { url: character.image }),
            children: [Text(h, `${character.name} \`${character.species}\``)],
          }),
          Text(h, character.status),
        ],
      })
    : Container(h, { children: [Text(h, "No character selected")] });

/** Picker for the characters on the current page. Omitted when the page is empty. */
export const CharacterSelect = <Msg>(
  h: H<Msg>,
  options: {
    readonly characters: ReadonlyArray<Character>;
    readonly selectedId: number | undefined;
    readonly disabled: boolean;
    readonly onSelect: (id: string) => Msg;
  },
) =>
  options.characters.length === 0
    ? false
    : ActionRow(h, {
        children: [
          Select(h, {
            disabled: options.disabled,
            onChange: (interaction) => options.onSelect(interaction.values[0] ?? ""),
            children: options.characters.map((entry) =>
              Option(h, {
                value: String(entry.id),
                label: entry.name,
                description: `${entry.species} - ${entry.status}`,
                selected: entry.id === options.selectedId,
                emoji: statusEmoji(entry.status),
              }),
            ),
          }),
        ],
      });
