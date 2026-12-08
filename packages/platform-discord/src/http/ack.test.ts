import { Effect } from "effect";
import { describe, expect, it } from "@effect/vitest";
import type { InteractionsClientShape } from "../client/core";
import { DiscordRestError, type DiscordRestShape } from "../rest";
import {
  DeferStep,
  EditStep,
  ModalStep,
  SendStep,
  deferStep,
  editStep,
  interactionAck,
  modalStep,
  sendStep,
} from "./ack";
import { RestInteraction } from "./interaction";
import { InteractionResponseType, type DiscordInteractionResponse } from "./raw";

const pending = interactionAck({ initialResponseSent: false, mode: "inline" });

const sendInput = {
  mode: "inline" as const,
  hasFiles: false,
  hasMessage: false,
  messageId: "",
  forceReply: true,
};

describe("interaction acknowledgment", () => {
  it("claims each initial callback once", () => {
    const [inline, answered] = sendStep(pending, sendInput);
    expect(SendStep.$is("Inline")(inline)).toBe(true);
    if (SendStep.$is("Inline")(inline)) {
      expect(inline.responseType).toBe(InteractionResponseType.channelMessage);
    }
    expect(answered).toMatchObject({
      responded: true,
      replied: true,
      deferred: false,
      modal: false,
    });

    const [again, unchanged] = sendStep(answered, sendInput);
    expect(SendStep.$is("FollowUp")(again)).toBe(true);
    expect(unchanged).toBe(answered);

    const [files, stillPending] = sendStep(pending, { ...sendInput, hasFiles: true });
    expect(SendStep.$is("RejectFiles")(files)).toBe(true);
    expect(stillPending).toBe(pending);

    const gateway = interactionAck({ initialResponseSent: false, mode: "gateway" });
    const [edit, claimed] = editStep(gateway, "gateway", false);
    expect(EditStep.$is("Gateway")(edit)).toBe(true);
    const [rest] = editStep(claimed, "gateway", false);
    expect(EditStep.$is("Rest")(rest)).toBe(true);
  });

  it("records a defer without a second callback after the interaction is answered", () => {
    const [first, deferred] = deferStep(pending, "inline", InteractionResponseType.deferredUpdate);
    expect(DeferStep.$is("Inline")(first)).toBe(true);
    expect(deferred.deferred).toBe(true);
    expect(deferred.responded).toBe(true);
    expect(deferred.replied).toBe(false);

    const [again, still] = deferStep(deferred, "inline", InteractionResponseType.deferredUpdate);
    expect(DeferStep.$is("Recorded")(again)).toBe(true);
    expect(still).toMatchObject({ deferred: true, responded: true });
  });

  it("rejects a modal once the interaction has a callback or was deferred up front", () => {
    const [inline, claimed] = modalStep(pending, "inline");
    expect(ModalStep.$is("Inline")(inline)).toBe(true);
    expect(claimed.modal).toBe(true);

    const [rejected, unchanged] = modalStep(claimed, "inline");
    expect(ModalStep.$is("Rejected")(rejected)).toBe(true);
    expect(unchanged).toBe(claimed);

    const deferred = interactionAck({ initialResponseSent: true, mode: "deferred" });
    expect(deferred).toMatchObject({
      responded: true,
      deferred: true,
      replied: false,
      modal: false,
    });
    const [blocked] = modalStep(
      interactionAck({ initialResponseSent: false, mode: "deferred" }),
      "deferred",
    );
    expect(ModalStep.$is("Rejected")(blocked)).toBe(true);
  });

  it.effect("publishes one inline response when the same reply effect runs again", () =>
    Effect.gen(function* () {
      const responses: DiscordInteractionResponse[] = [];
      const calls: string[] = [];
      const interaction = new RestInteraction({
        raw: {
          id: "interaction",
          application_id: "app",
          type: 2,
          token: "token",
          channel_id: "channel",
        },
        client: client,
        rest: rest(calls),
        mode: "inline",
        respond: (response) =>
          Effect.sync(() => {
            responses.push(response);
          }),
      });
      const reply = interaction.reply({ content: "hello" });

      expect(interaction.replied).toBe(false);
      expect(interaction.deferred).toBe(false);

      yield* reply;
      expect(interaction.replied).toBe(true);
      expect(responses).toEqual([
        { type: InteractionResponseType.channelMessage, data: { content: "hello" } },
      ]);

      yield* Effect.all([reply, reply], { concurrency: "unbounded" });
      expect(responses).toHaveLength(1);
      expect(calls).toEqual(["followUp", "followUp"]);
    }),
  );

  it.effect("edits the original message when the handler already deferred", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const interaction = new RestInteraction({
        raw: {
          id: "interaction",
          application_id: "app",
          type: 2,
          token: "token",
        },
        client,
        rest: rest(calls),
        mode: "deferred",
        initialResponseSent: true,
        respond: () => Effect.die("deferred interactions do not buffer a body"),
      });

      expect(interaction.deferred).toBe(true);
      expect(interaction.replied).toBe(false);
      yield* interaction.send({ content: "later" });
      expect(calls).toEqual(["editOriginal"]);
      expect(interaction.replied).toBe(false);
    }),
  );
});

const client: InteractionsClientShape = {
  handleInteraction: () => Effect.void,
  closeRoots: Effect.void,
  addRoot: () => undefined,
  removeInteractionListener: () => undefined,
};

const unused: Effect.Effect<never, DiscordRestError> = Effect.fail(
  new DiscordRestError({
    operation: "unused",
    message: "unused",
    cause: "unused",
  }),
);

const recorded = (name: string, calls: string[]): Effect.Effect<unknown, DiscordRestError> =>
  Effect.sync(() => {
    calls.push(name);
    return { id: "message", channel_id: "channel" };
  });

const rest = (calls: string[]): DiscordRestShape => ({
  editChannelMessage: () => recorded("editChannelMessage", calls),
  editOriginal: () => recorded("editOriginal", calls),
  followUp: () => recorded("followUp", calls),
  createMessage: () => recorded("createMessage", calls),
  updateMessage: () => recorded("updateMessage", calls),
  createInteractionResponse: () => recorded("createInteractionResponse", calls),
  bulkSetApplicationCommands: () => unused,
  bulkSetGuildApplicationCommands: () => unused,
  getGuild: () => unused,
  getGatewayUrl: unused,
  getBotGateway: unused,
  getChannel: () => unused,
  getUser: () => unused,
});
