import { UiSchema } from "@effect/ui";
import { Fragment, component } from "@arona/platform-discord";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { SearchCharacters, type PageMetadata } from "../../queries/characters";
import { CharacterCard, CharacterSelect } from "./character";
import { Pagination } from "./pagination";
import { SearchModal, SearchSection } from "./search-form";

const SearchMessage = UiSchema.TaggedEnum({
  ClickedSearch: {},
  SubmittedSearch: { search: Schema.String },
  ChangedSelection: { id: Schema.String },
  ChangedPage: { page: Schema.Finite },
});

const SearchProps = Schema.Struct({ query: Schema.optional(Schema.String) });

/** Character browser mounted by the `/search` command. */
export const Search = component({
  name: "Search",
  props: SearchProps,
  model: Schema.Struct({
    search: Schema.String,
    page: Schema.Finite,
    selected: Schema.String,
    modalOpen: Schema.Boolean,
  }),
  message: SearchMessage,
  queries: {
    characters: {
      query: SearchCharacters,
      args: ({ model }) => ({ query: model.search, page: model.page }),
    },
  },
}).make({
  init: ($) => ({
    search: $.props.query ?? "",
    page: 1,
    selected: "",
    modalOpen: false,
  }),
  update: {
    ClickedSearch: ($) => $.evolve({ modalOpen: true }),
    SubmittedSearch: ($, message) =>
      $.evolve({
        search: message.search,
        page: 1,
        selected: "",
        modalOpen: false,
      }),
    ChangedSelection: ($, message) => $.evolve({ selected: message.id }),
    ChangedPage: ($, message) => $.evolve({ page: Math.max(1, message.page), selected: "" }),
  },
  view: (h, model) => {
    const result = h.queries.characters;
    const loaded = AsyncResult.isSuccess(result) ? result.value : undefined;
    const characters = loaded?.characters ?? [];
    const pageMetadata: PageMetadata | null = loaded?.pageMetadata ?? null;
    const isLoading = AsyncResult.isInitial(result) || AsyncResult.isWaiting(result);
    const pages = pageMetadata?.pages ?? 0;
    const canNavigate = !isLoading && pageMetadata !== null && pages > 0;
    const character =
      characters.find((entry) => String(entry.id) === model.selected) ?? characters[0];
    const previousDisabled = !canNavigate || model.page <= 1;
    const nextDisabled =
      !canNavigate || (pageMetadata !== null && pageMetadata.pages <= model.page);

    return Fragment(h, {
      children: [
        SearchSection(h, {
          query: model.search,
          disabled: isLoading,
          onSearch: SearchMessage.ClickedSearch(),
        }),
        CharacterCard(h, character),
        CharacterSelect(h, {
          characters,
          selectedId: character?.id,
          disabled: isLoading,
          onSelect: (id) => SearchMessage.ChangedSelection({ id }),
        }),
        Pagination(h, {
          page: model.page,
          pageCount: pageMetadata?.pages,
          previousDisabled,
          nextDisabled,
          onPage: (page) => SearchMessage.ChangedPage({ page }),
        }),
        model.modalOpen
          ? SearchModal(h, {
              query: model.search,
              onSubmit: (search) => SearchMessage.SubmittedSearch({ search }),
            })
          : false,
      ],
    });
  },
});
