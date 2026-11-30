import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

const Character = Schema.Struct({
  id: Schema.Finite,
  name: Schema.String,
  status: Schema.String,
  species: Schema.String,
  image: Schema.String,
});

export type Character = typeof Character.Type;

const PageMetadata = Schema.Struct({
  count: Schema.Finite,
  pages: Schema.Finite,
  next: Schema.NullOr(Schema.String),
  prev: Schema.NullOr(Schema.String),
});

export type PageMetadata = typeof PageMetadata.Type;

const SearchResult = Schema.Struct({
  characters: Schema.Array(Character),
  pageMetadata: Schema.NullOr(PageMetadata),
});

export type SearchResultValue = typeof SearchResult.Type;

const SearchResponse = Schema.Struct({
  info: Schema.optional(PageMetadata),
  results: Schema.optional(Schema.Array(Character)),
});

const emptyResult: SearchResultValue = {
  characters: [],
  pageMetadata: null,
};

/** One page of characters from the Rick and Morty API. */
export class SearchCharacters extends Query.Service<SearchCharacters>()(
  "rick-and-morty/SearchCharacters",
  {
    args: { query: Schema.String, page: Schema.Finite },
    success: SearchResult,
    error: Schema.Never,
    staleTime: "5 minutes",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      return ({ query, page }) =>
        Effect.gen(function* () {
          const response = yield* http.get(
            `https://rickandmortyapi.com/api/character/?name=${encodeURIComponent(query)}&page=${page}`,
          );
          if (response.status === 404) return emptyResult;
          if (response.status >= 400) {
            yield* Effect.logWarning(
              `Rick and Morty search returned HTTP ${response.status} for "${query}" page ${page}`,
            );
            return emptyResult;
          }

          const data = yield* HttpClientResponse.schemaBodyJson(SearchResponse)(response);
          return {
            characters: data.results ?? [],
            pageMetadata: data.info ?? null,
          };
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `Rick and Morty search failed for "${query}" page ${page}`,
              cause,
            ).pipe(Effect.as(emptyResult)),
          ),
        );
    }),
  );
}

/** `SearchCharacters` provided with the platform fetch client. */
export const SearchCharactersLive = SearchCharacters.layer.pipe(
  Layer.provide(FetchHttpClient.layer),
);
