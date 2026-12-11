// fallow-ignore-file unused-class-member -- public host API used by adapters and tests
import {
  BotHost as BaseBotHost,
  MessageErrorCode,
  MessageRepair,
  messageTargetError,
  type BotNode,
  TelemetrySpans,
  withSpan,
} from "@arona/core";
import { Effect, Result } from "effect";
import { Renderer } from "effect/ui";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { SecureRandom } from "effect/crypto";
import { encodeCallbackData } from "../serialize/callback-data";
import { callbackDataOf, serializeMessage } from "../serialize";
import { type TelegramMessageTarget, MessageTarget } from "./target";
import type { TelegramCallbackQuery, TelegramMessagePayload } from "../types";
import { Host } from "../vocabulary";

const interactiveTags = new Set(["button"]);

export interface TelegramHostOptions {
  /** The message-root key. Tests can pass a deterministic value. */
  readonly prefix?: string | undefined;
  readonly onCommit?: (payload: TelegramMessagePayload) => void;
  /** A tree that cannot be serialized. The message is the failure reason. */
  readonly onCommitError?: ((message: string) => void) | undefined;
}

/**
 * The Telegram host: the shared bot node tree plus message serialization and
 * callback-data routing.
 *
 * Each interactive node gets `tg1.<root>.<interaction id>` as its callback
 * data. The host indexes those strings, so a callback routes to the exact
 * button that produced it without re-walking the tree. An id that would break
 * Telegram's 64-byte limit never reaches the API: the commit reports it as a
 * target failure instead.
 */
export class TelegramHost extends BaseBotHost {
  /** The message-root key embedded in every callback. */
  readonly root: string;
  readonly #onCommit: ((payload: TelegramMessagePayload) => void) | undefined;
  readonly #onCommitError: ((message: string) => void) | undefined;
  #nodesByCallbackData = new Map<string, BotNode>();
  #callbackDataByNode = new Map<BotNode, string>();
  #indexListener: ((ids: ReadonlyArray<string>) => void) | undefined;

  constructor(options: TelegramHostOptions = {}) {
    const root = options.prefix ?? SecureRandom.uuidV4Unsafe().slice(0, 8);
    super({ name: "telegram", prefix: root, interactiveTags });
    this.root = root;
    this.#onCommit = options.onCommit;
    this.#onCommitError = options.onCommitError;
  }

  /** Callback data currently routed by this host. */
  interactionIds(): ReadonlyArray<string> {
    return [...this.#nodesByCallbackData.keys()];
  }

  /** Replaces the client index whenever a commit changes callback data. */
  setInteractionIndex(listener: (ids: ReadonlyArray<string>) => void): void {
    this.#indexListener = listener;
    listener(this.interactionIds());
  }

  commit(): void {
    const nodes = this.nodes();
    let failure = this.prepareInteractionIds(nodes);
    this.#nodesByCallbackData.clear();
    this.#callbackDataByNode.clear();

    for (const node of nodes) {
      if (node.tag !== "button" || Object.keys(node.handlers).length === 0) continue;
      const customId = node.customId;
      if (customId === null) {
        failure ??= `Button ${node.id} has no interaction id`;
        continue;
      }
      const encoded = encodeCallbackData({ root: this.root, key: customId });
      if (Result.isFailure(encoded)) {
        failure ??= encoded.failure.message;
        continue;
      }
      this.#nodesByCallbackData.set(encoded.success, node);
      this.#callbackDataByNode.set(node, encoded.success);
    }

    if (failure !== undefined) {
      this.#onCommitError?.(failure);
    } else {
      const serialized = serializeMessage(this.container, {
        callbackData: (node) => this.#callbackDataByNode.get(node) ?? callbackDataOf(node),
      });
      if (Result.isFailure(serialized)) this.#onCommitError?.(serialized.failure.message);
      else this.#onCommit?.(serialized.success);
    }

    this.#indexListener?.(this.interactionIds());
    this.recordCommit();
  }

  /**
   * The payload for the current tree, without sending it. With `inert`, the
   * keyboard is dropped: a historical copy has no live handlers, and Telegram
   * has no disabled buttons.
   */
  snapshot(inert = false): TelegramMessagePayload {
    return Result.getOrThrow(
      serializeMessage(this.container, {
        inert,
        callbackData: (node) => this.#callbackDataByNode.get(node) ?? callbackDataOf(node),
      }),
    );
  }

  /** Whether a rendered button owns this callback data. */
  handles(callbackData: string): boolean {
    return this.#nodesByCallbackData.has(callbackData);
  }

  /**
   * Routes a callback query to the rendered button handler.
   *
   * Telegram keeps a spinner on the pressed button until the query is
   * answered, so the query is answered before the handler runs. A stale query
   * (its button no longer exists) is answered too, so the spinner stops even
   * though nothing changes.
   */
  dispatchInteraction(query: TelegramCallbackQuery): Effect.Effect<boolean> {
    return withSpan(this.#dispatchInteraction(query), TelemetrySpans.messageInteraction, {
      kind: "consumer",
      attributes: {
        "messaging.system": "telegram",
        "arona.interaction.type": "callback_query",
      },
    });
  }

  #dispatchInteraction(query: TelegramCallbackQuery): Effect.Effect<boolean> {
    return Effect.gen({ self: this }, function* () {
      const node = this.#nodesByCallbackData.get(query.data);
      const handler = node?.handlers["click"];
      const dispatch = node?.dispatch;

      if (
        node === undefined ||
        handler === undefined ||
        dispatch === null ||
        dispatch === undefined
      ) {
        yield* query.answer.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Telegram stale callback could not be answered", cause),
          ),
        );
        return false;
      }

      yield* query.answer;
      const before = this.commits;
      const handled = dispatch("click", handler, query);
      if (!handled) return false;

      yield* this.waitForCommit(before);
      return true;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Telegram interaction dispatch failed", cause).pipe(Effect.as(false)),
      ),
    );
  }

  /** Provides this host and the Effect UI renderer for a `MessageTarget`. */
  static layer(
    options: TelegramHostLayerOptions = {},
  ): Layer.Layer<Host | Renderer.Renderer, never, MessageTarget> {
    return Layer.effectContext(
      Effect.gen(function* () {
        const target = yield* MessageTarget;
        const host = create(target, options);
        const context = yield* Effect.context();
        return Context.add(Context.add(context, Host, host), Renderer.Renderer, { host });
      }),
    );
  }

  /** Provides an existing host instance and the renderer. */
  static layerFrom(host: TelegramHost): Layer.Layer<Host | Renderer.Renderer> {
    return Layer.merge(Layer.succeed(Host, host), Renderer.layer(host));
  }
}

export type TelegramHostLayerOptions = Omit<TelegramHostOptions, "onCommit" | "onCommitError">;

/** Creates a host for rendering one snapshot without a live target. */
export function createCapture(): TelegramHost {
  return new TelegramHost();
}

/** Creates a host wired to a message target. */
export function create(
  target: TelegramMessageTarget,
  options: TelegramHostLayerOptions = {},
): TelegramHost {
  return new TelegramHost({
    ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
    onCommit: (payload) => target.queue(payload),
    onCommitError: (message) =>
      target.fail(
        messageTargetError(message, new Error(message), MessageErrorCode.send, MessageRepair.send),
      ),
  });
}
