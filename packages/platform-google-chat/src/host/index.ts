// fallow-ignore-file unused-class-member -- public host API used by adapters and tests
import {
  BotHost as BaseBotHost,
  MessageErrorCode,
  MessageRepair,
  messageTargetError,
  TelemetrySpans,
  withSpan,
  type BotNode,
} from "@arona/core";
import { Effect } from "effect";
import { Renderer } from "effect/ui";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { ACTION_ID_PARAMETER, MAX_ACTION_ID_LENGTH } from "../constants";
import { actionIdOf, serializeMessage } from "../serialize";
import type { GoogleChatAction, GoogleChatMessagePayload } from "../schema";
import type { GoogleChatActionPayload } from "../transport/types";
import { Host } from "../vocabulary";
import { type GoogleChatMessageTarget, MessageTarget } from "./target";

const interactiveTags = new Set(["button", "selectionInput"]);

/** The event a tag dispatches when Google Chat reports an interaction. */
const eventOf = (node: BotNode): string => (node.tag === "selectionInput" ? "change" : "click");

const actionIdFrom = (action: GoogleChatAction): string | undefined => {
  for (const parameter of action.parameters ?? []) {
    if (parameter.key === ACTION_ID_PARAMETER) return parameter.value;
  }
  return undefined;
};

export interface GoogleChatHostOptions {
  /** Prefix for generated ids. Tests can pass a deterministic value. */
  readonly prefix?: string | undefined;
  readonly onCommit?: ((payload: GoogleChatMessagePayload) => void) | undefined;
  /** A tree that cannot be serialized. The message is the failure reason. */
  readonly onCommitError?: ((message: string) => void) | undefined;
}

/**
 * The Google Chat host: the shared bot node tree plus Cards v2 serialization
 * and card action routing.
 */
export class GoogleChatHost extends BaseBotHost {
  readonly #onCommit: ((payload: GoogleChatMessagePayload) => void) | undefined;
  readonly #onCommitError: ((message: string) => void) | undefined;
  #nodesByActionId = new Map<string, BotNode>();
  #indexListener: ((ids: ReadonlyArray<string>) => void) | undefined;

  constructor(options: GoogleChatHostOptions = {}) {
    super({
      name: "google-chat",
      ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
      interactiveTags,
      maxInteractionIdLength: MAX_ACTION_ID_LENGTH,
    });
    this.#onCommit = options.onCommit;
    this.#onCommitError = options.onCommitError;
  }

  /** Action ids currently routed by this host. */
  interactionIds(): ReadonlyArray<string> {
    return [...this.#nodesByActionId.keys()];
  }

  /** Replaces the client index whenever a commit changes action ids. */
  setInteractionIndex(listener: (ids: ReadonlyArray<string>) => void): void {
    this.#indexListener = listener;
    listener(this.interactionIds());
  }

  commit(): void {
    const nodes = this.nodes();
    const invalid = this.prepareInteractionIds(nodes);
    this.#nodesByActionId.clear();
    for (const node of nodes) {
      if (interactiveTags.has(node.tag) && Object.keys(node.handlers).length > 0) {
        this.#nodesByActionId.set(actionIdOf(node), node);
      }
    }
    if (invalid !== undefined) {
      this.#onCommitError?.(invalid);
    } else {
      try {
        this.#onCommit?.(serializeMessage(this.container));
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        this.#onCommitError?.(message);
      }
    }
    this.#indexListener?.(this.interactionIds());
    this.recordCommit();
  }

  /**
   * The Cards v2 payload for the current tree, without sending it. With
   * `inert`, controls render disabled, for a historical copy a live root
   * cannot route.
   */
  snapshot(inert = false): GoogleChatMessagePayload {
    const nodes = this.nodes();
    if (!inert) return serializeMessage(this.container);
    const saved = nodes.map((node) => [node, node.props] as const);
    this.freeze(nodes);
    try {
      return serializeMessage(this.container);
    } finally {
      for (const [node, props] of saved) node.props = props;
    }
  }

  /** Whether a rendered control owns this action id. */
  handles(actionId: string): boolean {
    return this.#nodesByActionId.has(actionId);
  }

  /**
   * Routes a Google Chat card action to the rendered control handler.
   *
   * The action is acknowledged before the handler runs and the message is
   * updated through the target after the renderer commits.
   */
  dispatchInteraction(payload: GoogleChatActionPayload): Effect.Effect<boolean> {
    return withSpan(this.#dispatchInteraction(payload), TelemetrySpans.messageInteraction, {
      kind: "consumer",
      attributes: {
        "messaging.system": "google-chat",
        "arona.interaction.type": "card_action",
      },
    });
  }

  #dispatchInteraction(payload: GoogleChatActionPayload): Effect.Effect<boolean> {
    return Effect.gen({ self: this }, function* () {
      const actionId = actionIdFrom(payload.action);
      if (actionId === undefined) {
        yield* payload.ack;
        return false;
      }

      const node = this.#nodesByActionId.get(actionId);
      if (node === undefined) {
        yield* payload.ack;
        return false;
      }

      const event = eventOf(node);
      const handler = node.handlers[event];
      if (handler === undefined || node.dispatch === null) {
        yield* payload.ack;
        return false;
      }

      yield* payload.ack;
      const before = this.commits;
      const handled = node.dispatch(event, handler, payload);
      if (!handled) return false;

      yield* this.waitForCommit(before);
      return true;
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Google Chat interaction dispatch failed", cause).pipe(Effect.as(false)),
      ),
    );
  }

  /** Provides this host and the Effect UI renderer for a `MessageTarget`. */
  static layer(
    options: GoogleChatHostLayerOptions = {},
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
  static layerFrom(host: GoogleChatHost): Layer.Layer<Host | Renderer.Renderer> {
    return Layer.merge(Layer.succeed(Host, host), Renderer.layer(host));
  }
}

export type GoogleChatHostLayerOptions = Omit<GoogleChatHostOptions, "onCommit" | "onCommitError">;

/** Creates a host for rendering one snapshot without a live target. */
export function createCapture(): GoogleChatHost {
  return new GoogleChatHost();
}

/** Creates a host wired to a message target. */
export function create(
  target: GoogleChatMessageTarget,
  options: GoogleChatHostLayerOptions = {},
): GoogleChatHost {
  return new GoogleChatHost({
    ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
    onCommit: (payload) => target.queue(payload),
    onCommitError: (message) =>
      target.fail(
        messageTargetError(message, new Error(message), MessageErrorCode.send, MessageRepair.send),
      ),
  });
}
