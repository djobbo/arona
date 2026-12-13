// fallow-ignore-file unused-class-member -- public host API used by renderers and tests
import {
  BotHost as BaseBotHost,
  MessageErrorCode,
  MessageRepair,
  messageTargetError,
  parseInteractionId,
  TelemetrySpans,
  withSpan,
  type BotNode,
} from "@arona/core";
import { Effect } from "effect";
import { Renderer } from "effect/ui";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import { actionIdOf, serializeCard } from "../card";
import type { AdaptiveCardActionInvoke, TeamsInvokePayload } from "../transport/types";
import type { TeamsCardSnapshot } from "../types";
import { Host } from "../vocabulary";
import { type TeamsMessageTarget, MessageTarget } from "./target";

const interactiveTags = new Set(["submit"]);
/** Teams rejects an Adaptive Card action id longer than 255 characters. */
const MAX_ACTION_ID_LENGTH = 255;

/** What happened to one `adaptiveCard/action` invoke. */
export type TeamsDispatchOutcome = "handled" | "stale" | "ignored";

export interface TeamsHostOptions {
  /** Prefix for generated ids. Tests can pass a deterministic value. */
  readonly prefix?: string | undefined;
  readonly onCommit?: (snapshot: TeamsCardSnapshot) => void;
  /** A tree that cannot be serialized. The message is the failure reason. */
  readonly onCommitError?: ((message: string) => void) | undefined;
  /** Tags that were skipped because Adaptive Cards cannot show them. */
  readonly onUnsupported?: ((tags: ReadonlyArray<string>) => void) | undefined;
}

/** Reads the routing id from an invoke action. */
export const actionIdOfInvoke = (action: AdaptiveCardActionInvoke): string | undefined => {
  if (action.id !== undefined) return action.id;
  if (action.verb !== undefined) return action.verb;
  const fromData = action.data?.["actionId"];
  return typeof fromData === "string" ? fromData : undefined;
};

/**
 * The Teams host: the shared bot node tree plus Adaptive Card serialization
 * and `adaptiveCard/action` invoke routing.
 */
export class TeamsHost extends BaseBotHost {
  readonly #onCommit: ((snapshot: TeamsCardSnapshot) => void) | undefined;
  readonly #onCommitError: ((message: string) => void) | undefined;
  readonly #onUnsupported: ((tags: ReadonlyArray<string>) => void) | undefined;
  #nodesByActionId = new Map<string, BotNode>();
  #indexListener: ((ids: ReadonlyArray<string>) => void) | undefined;

  constructor(options: TeamsHostOptions = {}) {
    super({
      name: "teams",
      ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
      interactiveTags,
      maxInteractionIdLength: MAX_ACTION_ID_LENGTH,
    });
    this.#onCommit = options.onCommit;
    this.#onCommitError = options.onCommitError;
    this.#onUnsupported = options.onUnsupported;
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
      if (node.tag === "submit" && Object.keys(node.handlers).length > 0) {
        this.#nodesByActionId.set(actionIdOf(node), node);
      }
    }
    if (invalid !== undefined) {
      this.#onCommitError?.(invalid);
      this.#indexListener?.(this.interactionIds());
      this.recordCommit();
      return;
    }

    const serialized = serializeCard(this.container);
    this.#onCommit?.({ card: serialized.card, cardId: serialized.cardId });
    if (serialized.unsupported.length > 0) {
      this.#onUnsupported?.(serialized.unsupported);
    }
    this.#indexListener?.(this.interactionIds());
    this.recordCommit();
  }

  /**
   * The Adaptive Card snapshot for the current tree, without sending it. With
   * `inert`, actions render disabled, for a historical copy a live root
   * cannot route.
   */
  snapshot(inert = false): TeamsCardSnapshot {
    const nodes = this.nodes();
    if (!inert) {
      const serialized = serializeCard(this.container);
      return { card: serialized.card, cardId: serialized.cardId };
    }
    const saved = nodes.map((node) => [node, node.props] as const);
    this.freeze(nodes);
    try {
      const serialized = serializeCard(this.container);
      return { card: serialized.card, cardId: serialized.cardId };
    } finally {
      for (const [node, props] of saved) node.props = props;
    }
  }

  /** Whether a rendered action owns this Teams action id. */
  handles(actionId: string): boolean {
    return this.#nodesByActionId.has(actionId);
  }

  #isStale(actionId: string): boolean {
    const session = this.session;
    if (session === null) return false;
    const parts = parseInteractionId(actionId);
    return parts !== undefined && parts.sessionId === session.id && parts.version < session.version;
  }

  /**
   * Routes an `adaptiveCard/action` invoke to the rendered action handler.
   *
   * A stale action renders an earlier session version and is rejected before
   * the component sees it. A routed action is acknowledged before the handler
   * runs, then the host waits for the resulting commit so an edit can be sent
   * before the caller returns.
   */
  dispatchInvoke(payload: TeamsInvokePayload): Effect.Effect<TeamsDispatchOutcome> {
    return withSpan(this.#dispatchInvoke(payload), TelemetrySpans.messageInteraction, {
      kind: "consumer",
      attributes: {
        "messaging.system": "teams",
        "arona.interaction.type": "adaptive_card_action",
      },
    });
  }

  #dispatchInvoke(payload: TeamsInvokePayload): Effect.Effect<TeamsDispatchOutcome> {
    return Effect.gen({ self: this }, function* () {
      const actionId = actionIdOfInvoke(payload.action);
      if (actionId === undefined) return "ignored";

      const node = this.#nodesByActionId.get(actionId);
      if (node === undefined) {
        yield* payload.ack;
        return "ignored";
      }
      if (this.#isStale(actionId)) {
        yield* payload.ack;
        return "stale";
      }

      const handler = node.handlers["submit"];
      if (handler === undefined || node.dispatch === null) return "ignored";

      yield* payload.ack;
      const before = this.commits;
      const handled = node.dispatch("submit", handler, payload);
      if (!handled) return "ignored";

      yield* this.waitForCommit(before);
      return "handled";
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Teams invoke dispatch failed", cause).pipe(Effect.as("ignored" as const)),
      ),
    );
  }

  /** Provides this host and the Effect UI renderer for a `MessageTarget`. */
  static layer(
    options: TeamsHostLayerOptions = {},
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
  static layerFrom(host: TeamsHost): Layer.Layer<Host | Renderer.Renderer> {
    return Layer.merge(Layer.succeed(Host, host), Renderer.layer(host));
  }
}

export type TeamsHostLayerOptions = Omit<TeamsHostOptions, "onCommit" | "onCommitError">;

/** Creates a host for rendering one snapshot without a live target. */
export function createCapture(): TeamsHost {
  return new TeamsHost();
}

/** Creates a host wired to a message target. */
export function create(target: TeamsMessageTarget, options: TeamsHostLayerOptions = {}): TeamsHost {
  return new TeamsHost({
    ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
    ...(options.onUnsupported === undefined ? {} : { onUnsupported: options.onUnsupported }),
    onCommit: (snapshot) => target.queue(snapshot),
    onCommitError: (message) =>
      target.fail(
        messageTargetError(message, new Error(message), MessageErrorCode.send, MessageRepair.send),
      ),
  });
}
