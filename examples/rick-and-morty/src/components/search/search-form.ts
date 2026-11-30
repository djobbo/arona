import type { View } from "@effect/ui";
import {
  Button,
  Label,
  Modal,
  Section,
  Text,
  TextInput,
  type ButtonInteraction,
  type H,
} from "@arona/platform-discord";

/** Current query and the button that opens the search modal. */
export const SearchSection = <Msg>(
  h: H<Msg>,
  options: {
    readonly query: string;
    readonly disabled: boolean;
    readonly onSearch: View.Handler<Msg, ButtonInteraction>;
  },
) =>
  Section(h, {
    accessory: Button(h, {
      onClick: options.onSearch,
      disabled: options.disabled,
      children: ["Search"],
    }),
    children: [
      Text(h, "### Search Character"),
      options.query ? Text(h, `Current search: ${options.query}`) : Text(h, "No search term set."),
    ],
  });

/** Name field submitted back to the search component. */
export const SearchModal = <Msg>(
  h: H<Msg>,
  options: {
    readonly query: string;
    readonly onSubmit: (query: string) => Msg;
  },
) =>
  Modal(h, {
    title: "Search Character",
    onSubmit: (payload) => options.onSubmit(payload.values.search ?? ""),
    children: [
      Label(h, {
        label: "Search for a character by name",
        children: [
          TextInput(h, {
            name: "search",
            style: "Short",
            value: options.query,
            placeholder: "e.g. Rick Sanchez, Morty Smith, etc.",
            minLength: 1,
            maxLength: 50,
          }),
        ],
      }),
    ],
  });
