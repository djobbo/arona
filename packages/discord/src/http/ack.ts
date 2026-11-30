import { Data } from "effect";
import { InteractionResponseType } from "./raw";

/** How this interaction delivers its first callback. */
export type InteractionMode = "inline" | "deferred" | "gateway";

/**
 * Monotonic claims on one Discord interaction.
 *
 * Discord accepts a single initial callback. The flags record which claim has
 * been taken so a later effect can follow up through REST instead of sending
 * a second callback. They are not exclusive phases: a reply can already be
 * claimed when a later defer is recorded.
 */
export interface InteractionAck {
  readonly responded: boolean;
  readonly replied: boolean;
  readonly deferred: boolean;
  readonly modal: boolean;
}

export const interactionAck = (options: {
  readonly initialResponseSent: boolean;
  readonly mode: InteractionMode;
}): InteractionAck => {
  const responded = options.initialResponseSent;
  return {
    responded,
    replied: false,
    deferred: responded && options.mode === "deferred",
    modal: false,
  };
};

const answer = (ack: InteractionAck): InteractionAck => ({
  ...ack,
  responded: true,
  replied: true,
});

/** What an edit should do, decided from the claim and the transport. */
export type EditStep = Data.TaggedEnum<{
  Modal: {};
  Gateway: {};
  RejectFiles: {};
  Inline: {};
  Rest: {};
}>;
export const EditStep = Data.taggedEnum<EditStep>();

export const editStep = (
  ack: InteractionAck,
  mode: InteractionMode,
  hasFiles: boolean,
): readonly [EditStep, InteractionAck] => {
  if (ack.modal) return [EditStep.Modal(), ack];
  if (mode === "gateway" && !ack.responded) return [EditStep.Gateway(), answer(ack)];
  if (mode === "inline" && hasFiles) return [EditStep.RejectFiles(), ack];
  if (mode === "inline" && !ack.responded) return [EditStep.Inline(), answer(ack)];
  return [EditStep.Rest(), ack];
};

/** What the first send should do. An edit is a separate claim. */
export type SendStep = Data.TaggedEnum<{
  Gateway: { readonly responseType: number };
  RejectFiles: {};
  Inline: { readonly responseType: number };
  DeferredOriginal: {};
  FollowUp: {};
  Edit: { readonly messageId: string };
}>;
export const SendStep = Data.taggedEnum<SendStep>();

const responseType = (forceReply: boolean, hasMessage: boolean): number =>
  forceReply || !hasMessage
    ? InteractionResponseType.channelMessage
    : InteractionResponseType.updateMessage;

export const sendStep = (
  ack: InteractionAck,
  input: {
    readonly mode: InteractionMode;
    readonly hasFiles: boolean;
    readonly hasMessage: boolean;
    readonly messageId: string;
    readonly forceReply: boolean;
  },
): readonly [SendStep, InteractionAck] => {
  const type = responseType(input.forceReply, input.hasMessage);
  if (input.mode === "gateway" && !ack.responded) {
    return [SendStep.Gateway({ responseType: type }), answer(ack)];
  }
  if (input.mode === "inline" && input.hasFiles) return [SendStep.RejectFiles(), ack];
  if (input.mode === "inline" && !ack.responded) {
    return [SendStep.Inline({ responseType: type }), answer(ack)];
  }
  if (input.mode === "deferred" && !input.hasMessage) return [SendStep.DeferredOriginal(), ack];
  if (!input.hasMessage) return [SendStep.FollowUp(), ack];
  return [SendStep.Edit({ messageId: input.messageId }), ack];
};

/** A defer always records the flag. Only a still-open interaction sends it. */
export type DeferStep = Data.TaggedEnum<{
  Recorded: {};
  Gateway: { readonly responseType: number };
  Inline: { readonly responseType: number };
}>;
export const DeferStep = Data.taggedEnum<DeferStep>();

export const deferStep = (
  ack: InteractionAck,
  mode: InteractionMode,
  responseType: number,
): readonly [DeferStep, InteractionAck] => {
  const deferred: InteractionAck = { ...ack, deferred: true };
  if (mode === "gateway" && !ack.responded) {
    return [DeferStep.Gateway({ responseType }), { ...deferred, responded: true }];
  }
  if (mode === "inline" && !ack.responded) {
    return [DeferStep.Inline({ responseType }), { ...deferred, responded: true }];
  }
  return [DeferStep.Recorded(), deferred];
};

/** A modal must be the initial callback. */
export type ModalStep = Data.TaggedEnum<{
  Rejected: {};
  Gateway: {};
  Inline: {};
}>;
export const ModalStep = Data.taggedEnum<ModalStep>();

export const modalStep = (
  ack: InteractionAck,
  mode: InteractionMode,
): readonly [ModalStep, InteractionAck] => {
  if (mode === "deferred" || ack.responded) return [ModalStep.Rejected(), ack];
  const claimed: InteractionAck = { ...ack, modal: true, replied: true, responded: true };
  return mode === "gateway" ? [ModalStep.Gateway(), claimed] : [ModalStep.Inline(), claimed];
};
