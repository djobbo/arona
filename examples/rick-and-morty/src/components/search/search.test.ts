import { mountMessage } from "@arona/platform-discord";
import { FakeChannel, asDiscordInteraction, findComponent } from "@arona/platform-discord/testing";
import { Deferred, Duration, Effect, Predicate } from "effect";
import { describe, expect, it, vi } from "@effect/vitest";
import {
  SearchCharacters,
  SearchCharactersLive,
  type SearchResultValue,
} from "../../queries/characters";
import { Search } from "./index";

const character = {
  id: 1,
  name: "Rick Sanchez",
  status: "Alive",
  species: "Human",
  image: "https://example.com/rick.png",
};

const morty = {
  id: 2,
  name: "Morty Smith",
  status: "Alive",
  species: "Human",
  image: "https://example.com/morty.png",
};

const summer = {
  id: 3,
  name: "Summer Smith",
  status: "Alive",
  species: "Human",
  image: "https://example.com/summer.png",
};

const pageMetadata = (page = 1, pages = 2) => ({
  count: 40,
  pages,
  next: page < pages ? String(page + 1) : null,
  prev: page > 1 ? String(page - 1) : null,
});

const loaded = (characters = [character, morty], page = 1, pages = 2) => ({
  characters,
  pageMetadata: pageMetadata(page, pages),
});

const empty = { characters: [], pageMetadata: null };

const settle = (): Effect.Effect<void> => Effect.sleep(Duration.millis(30));

const payload = (channel: FakeChannel) => channel.edits.at(-1) ?? channel.sent[0];

const textContents = (value: unknown): string[] => {
  const out: string[] = [];
  const visit = (node: unknown) => {
    if (!Predicate.isObject(node)) return;
    const record = node;
    if (record.type === 10 && typeof record.content === "string") out.push(record.content);
    for (const key of ["components", "items"]) {
      const children = record[key];
      if (Array.isArray(children)) for (const child of children) visit(child);
    }
    if (record.accessory) visit(record.accessory);
  };
  visit(value);
  return out;
};

const buttons = (value: unknown) => {
  const out: Array<Record<string, unknown>> = [];
  const visit = (node: unknown) => {
    if (!Predicate.isObject(node)) return;
    const record = node;
    if (record.type === 2) out.push(record);
    for (const key of ["components", "items"]) {
      const children = record[key];
      if (Array.isArray(children)) for (const child of children) visit(child);
    }
    if (record.accessory) visit(record.accessory);
  };
  visit(value);
  return out;
};

const fakeButton = (customId: string, showModal?: (builder: unknown) => Effect.Effect<void>) => {
  const interaction = {
    customId,
    replied: false,
    deferred: false,
    isButton: () => true,
    isChatInputCommand: () => false,
    isAnySelectMenu: () => false,
    isModalSubmit: () => false,
    isRepliable: () => true,
    reply: () => Effect.undefined,
    ...(showModal === undefined ? {} : { showModal }),
    deferUpdate: Effect.sync(() => {
      interaction.deferred = true;
    }),
  };
  return asDiscordInteraction(interaction);
};

const fakeSelect = (customId: string, values: string[]) => {
  const interaction = {
    customId,
    values,
    replied: false,
    deferred: false,
    isButton: () => false,
    isStringSelectMenu: () => true,
    isChatInputCommand: () => false,
    isAnySelectMenu: () => true,
    isModalSubmit: () => false,
    isRepliable: () => true,
    reply: () => Effect.undefined,
    deferUpdate: Effect.sync(() => {
      interaction.deferred = true;
    }),
  };
  return asDiscordInteraction(interaction);
};

const fakeModal = (customId: string, values: Record<string, string>) => {
  const interaction = {
    customId,
    fields: {
      getTextInputValue: (_name: string) => Object.values(values)[0] ?? "",
    },
    replied: false,
    deferred: false,
    isButton: () => false,
    isChatInputCommand: () => false,
    isAnySelectMenu: () => false,
    isModalSubmit: () => true,
    isRepliable: () => true,
    reply: () => Effect.undefined,
    deferUpdate: Effect.sync(() => {
      interaction.deferred = true;
    }),
  };
  return asDiscordInteraction(interaction);
};

const layerFor = (result: (args: { query: string; page: number }) => SearchResultValue) =>
  SearchCharacters.toLayer((args) => Effect.succeed(result(args)));

const pendingLayer = () => {
  const gates = new Map<number, Deferred.Deferred<SearchResultValue>>();
  const layer = SearchCharacters.toLayer(({ page }) => {
    const gate = Deferred.makeUnsafe<SearchResultValue>();
    gates.set(page, gate);
    return Deferred.await(gate);
  });
  const finish = (page: number, result: SearchResultValue) => {
    const gate = gates.get(page);
    return gate === undefined ? Effect.void : Deferred.succeed(gate, result);
  };
  return { finish, layer };
};

describe("rick-and-morty example", () => {
  it.live("renders the search, character display, select, and navigation", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountMessage(
        channel.asRef(),
        Search,
        { query: "rick" },
        {
          layer: layerFor(() => loaded()),
        },
      );

      yield* settle();
      const view = payload(channel);

      expect(textContents(view)).toEqual(
        expect.arrayContaining([
          "### Search Character",
          "Current search: rick",
          "Rick Sanchez `Human`",
          "Alive",
        ]),
      );

      const container = findComponent(view, (component) => component.type === 17);
      expect(container?.accent_color).toBe(5763719);

      const select = findComponent(view, (component) => component.type === 3);
      expect(select).toMatchObject({
        options: [
          {
            label: "Rick Sanchez",
            value: "1",
            description: "Human - Alive",
            default: true,
            emoji: { name: "🙂" },
          },
          { label: "Morty Smith", value: "2" },
        ],
      });

      expect(buttons(view).map((button) => button.label)).toEqual([
        "Search",
        "<<",
        "<",
        "Page 1 / 2",
        ">",
        ">>",
      ]);
      expect(findComponent(view, (component) => component.type === 11)).toMatchObject({
        media: { url: "https://example.com/rick.png" },
      });

      yield* root.close;
    }),
  );

  it.live("loads characters through the real HTTP query layer", () =>
    Effect.gen(function* () {
      const fetch = vi.fn((..._args: Parameters<typeof globalThis.fetch>) =>
        Promise.resolve(
          Response.json({
            info: pageMetadata(),
            results: [character, morty],
          }),
        ),
      );
      vi.stubGlobal("fetch", fetch);

      try {
        const channel = new FakeChannel();
        const { root } = yield* mountMessage(
          channel.asRef(),
          Search,
          { query: "rick" },
          {
            layer: SearchCharactersLive,
          },
        );

        yield* settle();
        const view = payload(channel);

        expect(fetch).toHaveBeenCalledOnce();
        expect(String(fetch.mock.calls[0]?.[0])).toBe(
          "https://rickandmortyapi.com/api/character/?name=rick&page=1",
        );
        expect(textContents(view)).toEqual(expect.arrayContaining(["Rick Sanchez `Human`"]));

        yield* root.close;
      } finally {
        vi.unstubAllGlobals();
      }
    }),
  );

  it.live("disables search, the picker, and pagination while a page is loading", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { finish, layer } = pendingLayer();
      const { root } = yield* mountMessage(channel.asRef(), Search, { query: "rick" }, { layer });

      yield* settle();
      expect(buttons(payload(channel)).every((button) => button.disabled)).toBe(true);

      yield* finish(1, loaded());
      yield* settle();
      const ready = buttons(payload(channel));
      expect(ready.find((button) => button.label === "Search")?.disabled).toBe(false);
      expect(ready.find((button) => button.label === ">")?.disabled).toBe(false);

      const next = ready.find((button) => button.label === ">");
      yield* root.interactionListener(fakeButton(String(next?.custom_id)));
      yield* settle();

      const loading = payload(channel);
      expect(buttons(loading).every((button) => button.disabled)).toBe(true);
      const select = findComponent(loading, (component) => component.type === 3);
      if (select !== undefined) expect(select.disabled).toBe(true);

      yield* finish(2, loaded([summer], 2));
      yield* settle();
      expect(textContents(payload(channel))).toEqual(
        expect.arrayContaining(["Summer Smith `Human`"]),
      );
      expect(buttons(payload(channel)).find((button) => button.label === "Search")?.disabled).toBe(
        false,
      );

      yield* root.close;
    }),
  );

  it.live("shows the empty state when the query returns no characters", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountMessage(
        channel.asRef(),
        Search,
        { query: "missing" },
        {
          layer: layerFor(() => empty),
        },
      );

      yield* settle();
      const view = payload(channel);

      expect(textContents(view)).toEqual(
        expect.arrayContaining(["Current search: missing", "No character selected"]),
      );
      expect(findComponent(view, (component) => component.type === 3)).toBeUndefined();
      expect(buttons(view).map((button) => button.label)).toEqual([
        "Search",
        "<<",
        "<",
        "Page 1",
        ">",
        ">>",
      ]);
      expect(buttons(view).find((button) => button.label === ">")?.disabled).toBe(true);

      yield* root.close;
    }),
  );

  it.live("updates the character display when the selection changes", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountMessage(
        channel.asRef(),
        Search,
        { query: "rick" },
        {
          layer: layerFor(() => loaded()),
        },
      );
      yield* settle();

      const select = findComponent(payload(channel), (component) => component.type === 3);
      yield* root.interactionListener(fakeSelect(String(select?.custom_id), ["2"]));
      yield* settle();

      const view = payload(channel);
      expect(textContents(view)).toEqual(expect.arrayContaining(["Morty Smith `Human`"]));
      expect(findComponent(view, (component) => component.type === 3)).toMatchObject({
        options: [
          { label: "Rick Sanchez", value: "1", default: false },
          { label: "Morty Smith", value: "2", default: true },
        ],
      });

      yield* root.close;
    }),
  );

  it.live("navigates pages with the arrow buttons", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountMessage(
        channel.asRef(),
        Search,
        { query: "rick" },
        {
          layer: layerFor(({ page }) => loaded(page === 1 ? [character, morty] : [summer], page)),
        },
      );
      yield* settle();

      const next = buttons(payload(channel)).find((button) => button.label === ">");
      yield* root.interactionListener(fakeButton(String(next?.custom_id)));
      yield* settle();

      const view = payload(channel);
      expect(textContents(view)).toEqual(expect.arrayContaining(["Summer Smith `Human`"]));
      expect(buttons(view).map((button) => button.label)).toEqual([
        "Search",
        "<<",
        "<",
        "Page 2 / 2",
        ">",
        ">>",
      ]);

      yield* root.close;
    }),
  );

  it.live("opens the search modal and searches on submit", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountMessage(
        channel.asRef(),
        Search,
        { query: "rick" },
        {
          layer: layerFor(({ query }) =>
            query === "morty"
              ? { characters: [morty], pageMetadata: pageMetadata(1, 1) }
              : loaded(),
          ),
        },
      );
      yield* settle();

      const search = buttons(payload(channel)).find((button) => button.label === "Search");
      const showModal = vi.fn((_builder: unknown) => Effect.void);
      yield* root.interactionListener(fakeButton(String(search?.custom_id), showModal));

      expect(showModal).toHaveBeenCalledOnce();
      const modal = showModal.mock.calls[0]?.[0] as {
        custom_id: string;
        title: string;
        components: unknown[];
      };
      expect(modal.title).toBe("Search Character");
      expect(JSON.stringify(modal.components)).toContain("Search for a character by name");

      yield* root.interactionListener(fakeModal(modal.custom_id, { search: "morty" }));
      yield* settle();

      const view = payload(channel);
      expect(textContents(view)).toEqual(
        expect.arrayContaining(["Current search: morty", "Morty Smith `Human`"]),
      );

      yield* root.close;
    }),
  );
});
