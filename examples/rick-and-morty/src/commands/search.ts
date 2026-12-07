import { SlashCommand } from "@arona/platform-discord";
import { Search } from "../components/search";
import { SearchCharactersLive } from "../queries/characters";

/** `/search` opens the character browser. */
export const search = SlashCommand.provide(
  SlashCommand.make("search", {
    description: "Search Rick and Morty API",
    options: {
      query: SlashCommand.string({ description: "Search query" }),
    },
    component: Search,
  }),
  SearchCharactersLive,
);
