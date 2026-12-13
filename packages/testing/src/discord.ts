import {
  MessageErrorCode,
  MessageRepair,
  componentNameOf,
  messageTargetError,
  mountBotMessage,
  type AnyComponent,
  type BotMessageTarget,
  type MessageMountError,
  type MessageTargetError,
} from "@arona/core";
import {
  DiscordHost,
  MessageTarget,
  makeDiscordMessageTarget,
  type DiscordChannel,
  type DiscordInteraction,
  type DiscordMessage,
  type DiscordMessageRoot,
  type DiscordMessageTarget,
} from "@arona/platform-discord";
import { Effect, Layer, Ref, Schema } from "effect";
import type { View } from "effect/ui";
import { advanceHarnessClock } from "./clock";
import { assertionError, unsupportedInteraction } from "./error";
import type { Harness, HarnessError, MessageCapture } from "./harness";
import { makeMessageCapture } from "./harness";
import { buttonInteraction, isSlackAction, type InteractionDescriptor } from "./interaction";
import { collectStrings, findJsonObject, jsonOf } from "./json";
import type { Recorder } from "./recorder";
import { Recorder as RecorderService, TimelineEventInput } from "./recorder";
import { makeTestInteraction } from "./discord-interaction";

/** The Components V2 shape captured from a fake Discord send or edit. */
export const DiscordPayload = Schema.Struct({
  components: Schema.Array(Schema.JsonObject),
  files: Schema.optional(Schema.Array(Schema.JsonObject)),
  content: Schema.optional(Schema.String),
  flags: Schema.optional(Schema.Finite),
});

export type DiscordPayload = typeof DiscordPayload.Type;

/** A Discord harness for one mounted message. */
export interface DiscordHarness extends Harness<"discord", DiscordPayload> {
  readonly message: DiscordMessage;
  readonly root: DiscordMessageRoot;
  /** Whether the last dispatched interaction was acknowledged. */
  readonly acknowledged: Effect.Effect<boolean>;
}

export interface DiscordHarnessOptions<LayerR = never, LayerE = never> {
  /** Stable prefix for generated component ids. Defaults to `test`. */
  readonly prefix?: string | undefined;
  readonly ephemeral?: boolean | undefined;
  /** Application layer for the component tree. */
  readonly layer?: Layer.Layer<unknown, LayerE, LayerR> | undefined;
  /** Use a caller-owned recorder instead of a fresh one. */
  readonly recorder?: Recorder["Service"] | undefined;
}

const decodePayload = (value: unknown): DiscordPayload =>
  Schema.decodeUnknownSync(DiscordPayload)(jsonOf(value));

const makeDiscordFake = (
  capture: MessageCapture<DiscordPayload>,
): { readonly channel: DiscordChannel; readonly message: DiscordMessage } => {
  const message: DiscordMessage = {
    id: "message-1",
    channelId: "channel-1",
    content: "",
    author: { id: "bot-1", username: "arona", bot: true },
    edit: (payload: unknown) => {
      const decoded = decodePayload(payload);
      return capture.recordEdit(decoded).pipe(Effect.as(message));
    },
    reply: (payload: unknown) => {
      const decoded = decodePayload(payload);
      return capture.recordSend(decoded).pipe(Effect.as(message));
    },
  };
  const channel: DiscordChannel = {
    id: "channel-1",
    send: (payload: unknown) => {
      const decoded = decodePayload(payload);
      return capture.recordSend(decoded).pipe(Effect.as(message));
    },
  };
  return { channel, message };
};

/** The text a reader sees in a Components V2 payload. */
export const discordPayloadText = (payload: DiscordPayload): string =>
  collectStrings(jsonOf(payload), ["content"]).join("\n");

const buttonId = (payload: DiscordPayload): string | undefined => {
  const found = findJsonObject(
    jsonOf(payload),
    (object) => object["type"] === 2 && typeof object["custom_id"] === "string",
  );
  const id = found?.["custom_id"];
  return typeof id === "string" ? id : undefined;
};

type SnapshotOf<Target> =
  Target extends BotMessageTarget<infer _Message, infer Snapshot> ? Snapshot : never;

type DiscordSnapshot = SnapshotOf<DiscordMessageTarget>;

const selectId = (payload: DiscordPayload): string | undefined => {
  const found = findJsonObject(
    jsonOf(payload),
    (object) =>
      typeof object["custom_id"] === "string" &&
      typeof object["type"] === "number" &&
      object["type"] !== 2,
  );
  const id = found?.["custom_id"];
  return typeof id === "string" ? id : undefined;
};

/**
 * Mounts a component against a fake Discord channel.
 *
 * The fake records every send and edit as JSON and acknowledges interactions.
 * Dispatch yields a fixed number of scheduler turns so a queued edit has been
 * applied before the next assertion.
 */
export const mountDiscord = <
  Name extends string,
  Props,
  Model,
  Msg,
  Events,
  R,
  V extends View.Elements,
  LayerR = never,
  LayerE = never,
>(
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: DiscordHarnessOptions<LayerR, LayerE> = {},
): Effect.Effect<DiscordHarness, MessageMountError | MessageTargetError | LayerE, LayerR> =>
  Effect.gen(function* () {
    const recorder = options.recorder ?? (yield* RecorderService.make);
    yield* recorder.record(
      TimelineEventInput.Mount({
        platform: "discord",
        component: componentNameOf(component),
        props: jsonOf(props),
      }),
    );
    const capture = yield* makeMessageCapture<DiscordPayload>("discord", recorder);
    const fake = makeDiscordFake(capture);
    const target = makeDiscordMessageTarget(
      fake.channel,
      options.ephemeral === true ? { ephemeral: true } : {},
    );
    const host = new DiscordHost({
      prefix: options.prefix ?? "test",
      onCommit: (snapshot) => target.queue(snapshot),
      onCommitError: (reason) =>
        target.fail(
          messageTargetError(reason, new Error(reason), MessageErrorCode.send, MessageRepair.send),
        ),
    });
    const base = DiscordHost.layerFrom(host).pipe(
      Layer.provideMerge(MessageTarget.layerFrom(target)),
    );
    const layer = options.layer === undefined ? base : Layer.merge(base, options.layer);
    const mounted = yield* mountBotMessage<
      DiscordHost,
      DiscordMessage,
      DiscordSnapshot,
      DiscordInteraction,
      Props,
      LayerR,
      LayerE
    >({
      component,
      props,
      host,
      target,
      container: host.container,
      layer,
      onInteraction: (interaction) =>
        host.dispatchInteraction(interaction).pipe(
          Effect.asVoid,
          Effect.catchCause((cause) =>
            Effect.logError("Discord interaction dispatch failed", cause),
          ),
        ),
      renderOptions: {},
    });
    const acknowledged = yield* Ref.make(false);

    return {
      platform: "discord",
      component: componentNameOf(component),
      message: mounted.message,
      root: mounted.root,
      events: recorder.events,
      timeline: recorder.timeline,
      sent: capture.sent,
      edits: capture.edits,
      latest: capture.latest,
      text: capture.latest.pipe(
        Effect.map((payload) => (payload === undefined ? "" : discordPayloadText(payload))),
      ),
      acknowledged: Ref.get(acknowledged),
      dispatch: (interaction) =>
        dispatchDiscord(recorder, mounted.root, target, acknowledged, interaction),
      click: (customId) =>
        capture.latest.pipe(
          Effect.flatMap((payload) => {
            const id = customId ?? (payload === undefined ? undefined : buttonId(payload));
            if (id === undefined) {
              return Effect.fail(
                assertionError("No Discord button was rendered", "a button", "no button"),
              );
            }
            return dispatchDiscord(
              recorder,
              mounted.root,
              target,
              acknowledged,
              buttonInteraction(id),
            );
          }),
        ),
      advance: (duration) => advanceHarnessClock(recorder, duration),
      close: mounted.root.close,
    } satisfies DiscordHarness;
  });

const dispatchDiscord = (
  recorder: Recorder["Service"],
  root: DiscordMessageRoot,
  target: DiscordMessageTarget,
  acknowledged: Ref.Ref<boolean>,
  descriptor: InteractionDescriptor,
): Effect.Effect<void, HarnessError> =>
  Effect.gen(function* () {
    yield* recorder.record(
      TimelineEventInput.Interaction({
        platform: "discord",
        interaction: jsonOf(descriptor),
      }),
    );
    if (isSlackAction(descriptor)) {
      return yield* unsupportedInteraction(
        "discord",
        jsonOf(descriptor),
        "Slack actions cannot be dispatched to a Discord host",
      );
    }
    yield* Ref.set(acknowledged, false);
    const interaction = makeTestInteraction(descriptor, acknowledged);
    if (interaction === undefined) {
      return yield* unsupportedInteraction(
        "discord",
        jsonOf(descriptor),
        `Discord does not know the ${descriptor._tag} interaction`,
      );
    }
    yield* root.interactionListener(interaction);
    yield* target.whenIdle;
  });

/** Finds the first select menu custom id in the newest payload. */
export const firstSelectId = (payload: DiscordPayload): string | undefined => selectId(payload);
