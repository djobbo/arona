import {
  MessageRootClient,
  TelemetryMetrics,
  TelemetrySpans,
  count,
  withSpan,
  type MessageRootClientShape,
  type RequestAdapterClient,
} from "@arona/core";
import { Cause, Context, Effect, Layer } from "effect";
import type * as HttpClient from "effect/http/HttpClient";
import type { TelegramBotApiOptions } from "../transport/bot-api";
import type { TelegramCallbackQueryWire } from "../transport/schema";
import {
  TelegramTransport,
  telegramCapabilities,
  type TelegramWebhookCapabilities,
} from "../transport/transport";
import type { TelegramError } from "../transport/errors";
import type { TelegramChatAction, TelegramTransportShape } from "../transport/types";
import type { TelegramCallbackQuery, TelegramUser } from "../types";

/** Bound root teardown so shutdown does not open one call per message. */
const CLOSE_CONCURRENCY = 8;

/** The root capabilities the client needs to route callback queries. */
export interface TelegramMessageRootLike {
  readonly uuid: string;
  readonly host: {
    handles(callbackData: string): boolean;
    interactionIds(): ReadonlyArray<string>;
    setInteractionIndex(listener: (ids: ReadonlyArray<string>) => void): void;
  };
  interactionListener(query: TelegramCallbackQuery): Effect.Effect<void>;
  readonly close: Effect.Effect<void>;
}

/** The Telegram client surface consumed by webhook and polling receivers. */
export interface AronaTelegramClientShape extends RequestAdapterClient<
  "webhook",
  TelegramWebhookCapabilities,
  TelegramCallbackQuery
> {
  /** The transport every render and status call goes through. */
  readonly transport: TelegramTransportShape;
  /** Shows a chat action such as "typing". */
  readonly chatAction: (
    chatId: string,
    action?: TelegramChatAction,
  ) => Effect.Effect<void, TelegramError>;
  /** Turns one decoded Bot API callback query into a routable query. */
  readonly callbackQuery: (wire: TelegramCallbackQueryWire) => TelegramCallbackQuery;
  addRoot(root: TelegramMessageRootLike): void;
  removeInteractionListener(uuid: string): void;
}

const userOf = (wire: TelegramCallbackQueryWire): TelegramUser | undefined =>
  wire.from === undefined
    ? undefined
    : {
        id: wire.from.id,
        isBot: wire.from.is_bot ?? false,
        ...(wire.from.first_name === undefined ? {} : { firstName: wire.from.first_name }),
        ...(wire.from.username === undefined ? {} : { username: wire.from.username }),
      };

interface TelegramRootRouting {
  readonly addRoot: (root: TelegramMessageRootLike) => void;
  readonly removeInteractionListener: (uuid: string) => void;
  readonly handleInteraction: (query: TelegramCallbackQuery) => Effect.Effect<void>;
  readonly closeRoots: Effect.Effect<void>;
}

/**
 * The root index and callback router.
 *
 * It reuses the host's interaction index, so a callback data string maps to the
 * root that produced it without scanning every rendered message.
 */
const makeRootRouting = (): TelegramRootRouting => {
  const roots = new Map<string, TelegramMessageRootLike>();
  const byCallbackData = new Map<string, TelegramMessageRootLike>();
  const idsByRoot = new Map<string, ReadonlyArray<string>>();

  const reindex = (root: TelegramMessageRootLike, ids: ReadonlyArray<string>): void => {
    for (const id of idsByRoot.get(root.uuid) ?? []) {
      if (byCallbackData.get(id)?.uuid === root.uuid) byCallbackData.delete(id);
    }
    idsByRoot.set(root.uuid, ids);
    for (const id of ids) byCallbackData.set(id, root);
  };

  const handleInteraction = (query: TelegramCallbackQuery): Effect.Effect<void> =>
    withSpan(
      Effect.gen(function* () {
        const root = byCallbackData.get(query.data);
        if (root !== undefined) {
          yield* root.interactionListener(query);
        } else {
          // A stale button (the message was edited or the root is gone) still
          // gets an answer so the client stops showing its spinner.
          yield* query.answer.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "Telegram stale callback could not be answered",
                Cause.squash(cause),
              ),
            ),
          );
        }

        yield* count(TelemetryMetrics.interactions, 1, {
          "messaging.system": "telegram",
          "arona.interaction.type": "callback_query",
          "arona.handled": root !== undefined,
        });
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Telegram callback failed", Cause.squash(cause)),
        ),
      ),
      TelemetrySpans.interaction,
      {
        kind: "consumer",
        attributes: {
          "messaging.system": "telegram",
          "arona.interaction.type": "callback_query",
        },
      },
    );

  const closeRoots: Effect.Effect<void> = Effect.suspend(() => {
    const current = [...roots.values()];
    roots.clear();
    byCallbackData.clear();
    idsByRoot.clear();
    return Effect.forEach(current, (root) => root.close, {
      discard: true,
      concurrency: CLOSE_CONCURRENCY,
    });
  });

  return {
    addRoot(root) {
      roots.set(root.uuid, root);
      root.host.setInteractionIndex((ids) => {
        if (roots.has(root.uuid)) reindex(root, ids);
      });
    },
    removeInteractionListener(uuid) {
      roots.delete(uuid);
      for (const id of idsByRoot.get(uuid) ?? []) {
        if (byCallbackData.get(id)?.uuid === uuid) byCallbackData.delete(id);
      }
      idsByRoot.delete(uuid);
    },
    handleInteraction,
    closeRoots,
  };
};

const makeClient = (
  transport: TelegramTransportShape,
  routing: TelegramRootRouting,
): AronaTelegramClientShape => ({
  mode: "webhook",
  capabilities: telegramCapabilities.webhook,
  transport,
  chatAction: (chatId, action = "typing") => transport.sendChatAction({ chatId, action }),
  callbackQuery: (wire) => ({
    id: wire.id,
    data: wire.data ?? "",
    ...(wire.message === undefined
      ? {}
      : { messageId: wire.message.message_id, chatId: String(wire.message.chat.id) }),
    ...(wire.from === undefined ? {} : { from: userOf(wire) }),
    answer: transport.answerCallbackQuery({ callbackQueryId: wire.id }),
  }),
  handleInteraction: routing.handleInteraction,
  addRoot: routing.addRoot,
  removeInteractionListener: routing.removeInteractionListener,
  destroy: routing.closeRoots,
});

/**
 * A Telegram bot as an Effect service.
 *
 * It owns Arona rendered message roots and routes callback queries to the
 * button handlers of the matching message. The transport is injected through
 * `TelegramTransport`, so the client never chooses a runtime or an HTTP client.
 *
 * Telegram delivers updates by webhook or long polling. Arona consumes neither
 * itself: the receiver decodes an update with `TelegramUpdateSchema`, turns its
 * `callback_query` into a query with `callbackQuery`, and calls
 * `handleInteraction`.
 */
export class AronaTelegramClient extends Context.Service<
  AronaTelegramClient,
  AronaTelegramClientShape
>()("@arona/platform-telegram/client/AronaTelegramClient") {
  /** Builds the client from an injected `TelegramTransport`. */
  static readonly layerFromTransport = (): Layer.Layer<
    AronaTelegramClient | TelegramTransport | MessageRootClient,
    never,
    TelegramTransport
  > =>
    Layer.effectContext(
      Effect.gen(function* () {
        const transport = yield* TelegramTransport;
        const routing = makeRootRouting();
        const client = makeClient(transport, routing);

        yield* Effect.addFinalizer(() => client.destroy);

        const rootClient: MessageRootClientShape = {
          addRoot: (root) => client.addRoot(root),
          removeInteractionListener: (uuid) => client.removeInteractionListener(uuid),
        };

        return Context.add(
          Context.add(
            Context.make(AronaTelegramClient, AronaTelegramClient.of(client)),
            TelegramTransport,
            transport,
          ),
          MessageRootClient,
          rootClient,
        );
      }),
    );

  /** Builds the client on top of the Bot API transport. */
  static readonly layerBotApi = (
    options: TelegramBotApiOptions,
  ): Layer.Layer<
    AronaTelegramClient | TelegramTransport | MessageRootClient,
    never,
    HttpClient.HttpClient
  > =>
    AronaTelegramClient.layerFromTransport().pipe(
      Layer.provide(TelegramTransport.layerBotApi(options)),
    );
}
