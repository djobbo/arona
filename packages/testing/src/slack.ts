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
  MessageTarget,
  SlackHost,
  SlackHostError,
  makeSlackMessageTarget,
  type SlackActionPayload,
  type SlackInteractionPayload,
  type SlackMessage,
  type SlackMessageRef,
  type SlackMessageRoot,
  type SlackMessageTarget,
  type SlackWebClientShape,
} from "@arona/platform-slack";
import { Effect, Layer, Ref, Schema } from "effect";
import type { View } from "effect/ui";
import { advanceHarnessClock } from "./clock";
import { assertionError, unsupportedInteraction } from "./error";
import type { Harness, HarnessError, MessageCapture } from "./harness";
import { makeMessageCapture } from "./harness";
import { isSlackAction, slackActionInteraction, type InteractionDescriptor } from "./interaction";
import { collectStrings, findJsonObject, jsonOf } from "./json";
import type { Recorder } from "./recorder";
import { Recorder as RecorderService, TimelineEventInput } from "./recorder";

/** The Block Kit payload captured from a fake Slack post or update. */
export const SlackPayload = Schema.Struct({
  channel: Schema.String,
  ts: Schema.optional(Schema.String),
  thread_ts: Schema.optional(Schema.String),
  blocks: Schema.Array(Schema.JsonObject),
  text: Schema.optional(Schema.String),
});

export type SlackPayload = typeof SlackPayload.Type;

/** One `views.open` request captured by the fake client. */
export const SlackOpenView = Schema.Struct({
  trigger_id: Schema.String,
  view: Schema.JsonObject,
});

export type SlackOpenView = typeof SlackOpenView.Type;

/** A Slack harness for one mounted message. */
export interface SlackHarness extends Harness<"slack", SlackPayload> {
  readonly message: SlackMessage;
  readonly root: SlackMessageRoot;
  /** Whether the last dispatched action was acknowledged. */
  readonly acknowledged: Effect.Effect<boolean>;
  /** Modal views opened by the rendered tree, in order. */
  readonly opened: Effect.Effect<ReadonlyArray<SlackOpenView>>;
}

export interface SlackHarnessOptions<LayerR = never, LayerE = never> {
  /** Stable prefix for generated block and action ids. Defaults to `test`. */
  readonly prefix?: string | undefined;
  /** Post the message outside its thread. Defaults to replying in the thread. */
  readonly replyInThread?: boolean | undefined;
  /** Application layer for the component tree. */
  readonly layer?: Layer.Layer<unknown, LayerE, LayerR> | undefined;
  readonly recorder?: Recorder["Service"] | undefined;
}

const decodePayload = (value: unknown): SlackPayload =>
  Schema.decodeUnknownSync(SlackPayload)(jsonOf(value));

interface SlackFake {
  readonly client: SlackWebClientShape;
  readonly opened: Ref.Ref<ReadonlyArray<SlackOpenView>>;
}

const makeSlackFake = (capture: MessageCapture<SlackPayload>): Effect.Effect<SlackFake> =>
  Effect.gen(function* () {
    const opened = yield* Ref.make<ReadonlyArray<SlackOpenView>>([]);
    let counter = 0;
    const client: SlackWebClientShape = {
      chat: {
        postMessage: (request) =>
          Effect.gen(function* () {
            counter += 1;
            const ts = `ts-${counter}`;
            const payload = decodePayload({
              channel: request.channel,
              ...(request.thread_ts === undefined ? {} : { thread_ts: request.thread_ts }),
              blocks: request.blocks,
              ...(request.text === undefined ? {} : { text: request.text }),
              ts,
            });
            yield* capture.recordSend(payload);
            return { ok: true, channel: request.channel, ts };
          }),
        update: (request) =>
          Effect.gen(function* () {
            const payload = decodePayload({
              channel: request.channel,
              ts: request.ts,
              blocks: request.blocks,
              ...(request.text === undefined ? {} : { text: request.text }),
            });
            yield* capture.recordEdit(payload);
            return { ok: true, channel: request.channel, ts: request.ts };
          }),
      },
      views: {
        open: (request) =>
          Effect.gen(function* () {
            const view = yield* Schema.decodeUnknownEffect(Schema.JsonObject)(
              jsonOf(request.view),
            ).pipe(Effect.orDie);
            yield* Ref.update(opened, (current) => [
              ...current,
              { trigger_id: request.trigger_id, view },
            ]);
            return { ok: true };
          }),
      },
    };
    return { client, opened };
  });

/** The text a reader sees in a Block Kit payload. */
export const slackPayloadText = (payload: SlackPayload): string =>
  collectStrings(jsonOf(payload), ["text"]).join("\n");

type SnapshotOf<Target> =
  Target extends BotMessageTarget<infer _Message, infer Snapshot> ? Snapshot : never;

type SlackSnapshot = SnapshotOf<SlackMessageTarget>;

const actionIdOf = (payload: SlackPayload): string | undefined => {
  const found = findJsonObject(
    jsonOf(payload),
    (object) => typeof object["action_id"] === "string",
  );
  const id = found?.["action_id"];
  return typeof id === "string" ? id : undefined;
};

/**
 * Mounts a component against a fake Slack Web API client.
 *
 * Posts and updates are captured as JSON, action acknowledgements are recorded,
 * and dispatch yields a fixed number of scheduler turns so the queued update
 * has been applied before an assertion runs.
 */
export const mountSlack = <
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
  ref: SlackMessageRef,
  component: AnyComponent<Name, Props, Model, Msg, Events, R, V>,
  props: Props,
  options: SlackHarnessOptions<LayerR, LayerE> = {},
): Effect.Effect<SlackHarness, MessageMountError | MessageTargetError | LayerE, LayerR> =>
  Effect.gen(function* () {
    const recorder = options.recorder ?? (yield* RecorderService.make);
    yield* recorder.record(
      TimelineEventInput.Mount({
        platform: "slack",
        component: componentNameOf(component),
        props: jsonOf(props),
      }),
    );
    const capture = yield* makeMessageCapture<SlackPayload>("slack", recorder);
    const fake = yield* makeSlackFake(capture);
    const target = makeSlackMessageTarget(
      fake.client,
      ref,
      options.replyInThread === undefined ? {} : { replyInThread: options.replyInThread },
    );
    const host = new SlackHost({
      prefix: options.prefix ?? "test",
      onCommit: (blocks) => target.queue(blocks),
      onCommitError: (reason) =>
        target.fail(
          messageTargetError(reason, new Error(reason), MessageErrorCode.send, MessageRepair.send),
        ),
      openModal: (request) =>
        fake.client.views.open({ trigger_id: request.triggerId, view: request.view }).pipe(
          Effect.asVoid,
          Effect.mapError(
            (cause) =>
              new SlackHostError({
                operation: "views.open",
                message: "Slack modal could not be opened",
                cause,
                code: "slack/view",
                repair: "Open the modal from a fresh interaction trigger and check views:write.",
              }),
          ),
        ),
    });
    const base = SlackHost.layerFrom(host).pipe(
      Layer.provideMerge(MessageTarget.layerFrom(target)),
    );
    const layer = options.layer === undefined ? base : Layer.merge(base, options.layer);
    const mounted = yield* mountBotMessage<
      SlackHost,
      SlackMessage,
      SlackSnapshot,
      SlackInteractionPayload,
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
      onInteraction: (payload) =>
        host.dispatchInteraction(payload).pipe(
          Effect.asVoid,
          Effect.catchCause((cause) => Effect.logError("Slack interaction dispatch failed", cause)),
        ),
      renderOptions: {},
    });
    const acknowledged = yield* Ref.make(false);

    return {
      platform: "slack",
      component: componentNameOf(component),
      message: mounted.message,
      root: mounted.root,
      events: recorder.events,
      timeline: recorder.timeline,
      sent: capture.sent,
      edits: capture.edits,
      latest: capture.latest,
      text: capture.latest.pipe(
        Effect.map((payload) => (payload === undefined ? "" : slackPayloadText(payload))),
      ),
      acknowledged: Ref.get(acknowledged),
      opened: Ref.get(fake.opened),
      dispatch: (interaction) =>
        dispatchSlack(recorder, mounted.root, target, acknowledged, interaction),
      click: (customId) =>
        capture.latest.pipe(
          Effect.flatMap((payload) => {
            const id = customId ?? (payload === undefined ? undefined : actionIdOf(payload));
            if (id === undefined) {
              return Effect.fail(
                assertionError("No Slack button was rendered", "a button", "no button"),
              );
            }
            return dispatchSlack(
              recorder,
              mounted.root,
              target,
              acknowledged,
              slackActionInteraction(id),
            );
          }),
        ),
      advance: (duration) => advanceHarnessClock(recorder, duration),
      close: mounted.root.close,
    } satisfies SlackHarness;
  });

const dispatchSlack = (
  recorder: Recorder["Service"],
  root: SlackMessageRoot,
  target: SlackMessageTarget,
  acknowledged: Ref.Ref<boolean>,
  descriptor: InteractionDescriptor,
): Effect.Effect<void, HarnessError> =>
  Effect.gen(function* () {
    yield* recorder.record(
      TimelineEventInput.Interaction({
        platform: "slack",
        interaction: jsonOf(descriptor),
      }),
    );
    if (!isSlackAction(descriptor)) {
      return yield* unsupportedInteraction(
        "slack",
        jsonOf(descriptor),
        `${descriptor._tag} is not a Slack block action`,
      );
    }
    yield* Ref.set(acknowledged, false);
    const action = {
      type: "button",
      action_id: descriptor.actionId,
      ...(descriptor.value === undefined ? {} : { value: descriptor.value }),
    };
    const payload: SlackActionPayload = {
      action,
      payload: action,
      body: {
        type: "block_actions",
        actions: [action],
        user: { id: "user-1", username: "tester" },
        trigger_id: "trigger-1",
      },
      ack: Ref.set(acknowledged, true),
    };
    yield* root.interactionListener(payload);
    yield* target.whenIdle;
  });

/** Finds the first block action id in the newest payload. */
export const firstActionId = (payload: SlackPayload): string | undefined => actionIdOf(payload);
