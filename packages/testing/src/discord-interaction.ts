import type { DiscordInteraction } from "@arona/platform-discord";
import { Effect, Ref } from "effect";
import type { InteractionDescriptor } from "./interaction";

const options = {
  get: () => undefined,
  getFocused: () => undefined,
  getString: () => null,
  getInteger: () => null,
  getNumber: () => null,
  getBoolean: () => null,
  getUser: () => null,
  getChannel: () => null,
  getRole: () => undefined,
  getMentionable: () => undefined,
  getAttachment: () => null,
  getSubcommand: () => null,
  getSubcommandGroup: () => null,
};

const fields = {
  getTextInputValue: () => "",
  getStringSelectValues: () => [],
  getSelectedUsers: () => [],
  getSelectedRoles: () => [],
  getSelectedChannels: () => [],
  getSelectedMentionables: () => [],
  getCheckbox: () => false,
  getCheckboxGroup: () => [],
  getRadioGroup: () => null,
  getUploadedFiles: () => [],
};

const base = (
  ack: Effect.Effect<void>,
  customId: string | undefined,
  values: ReadonlyArray<string>,
): DiscordInteraction => ({
  id: "interaction-1",
  applicationId: "application-1",
  token: "test-token",
  type: 3,
  ...(customId === undefined ? {} : { customId }),
  values,
  replied: false,
  deferred: false,
  options,
  fields,
  isButton: () => false,
  isStringSelectMenu: () => false,
  isAnySelectMenu: () => false,
  isModalSubmit: () => false,
  isChatInputCommand: () => false,
  isAutocomplete: () => false,
  isRepliable: () => true,
  reply: () => Effect.void,
  editReply: () => Effect.void,
  send: () => Effect.void,
  edit: () => Effect.void,
  update: () => Effect.void,
  followUp: () => Effect.void,
  deferUpdate: ack,
  deferReply: ack,
  showModal: () => Effect.void,
});

/**
 * Builds the SDK interaction a Discord host routes.
 *
 * Only descriptors the harness can faithfully replay are returned. A caller
 * receives `undefined` for a shape it cannot build, and the harness turns that
 * into an `UnsupportedInteractionError`.
 */
export const makeTestInteraction = (
  descriptor: InteractionDescriptor,
  acknowledged: Ref.Ref<boolean>,
): DiscordInteraction | undefined => {
  const ack = Ref.set(acknowledged, true);
  switch (descriptor._tag) {
    case "Button": {
      const interaction = base(ack, descriptor.customId, []);
      return {
        ...interaction,
        isButton: () => true,
      };
    }
    case "Select": {
      const interaction = base(ack, descriptor.customId, descriptor.values);
      return {
        ...interaction,
        isStringSelectMenu: () => true,
        isAnySelectMenu: () => true,
      };
    }
    case "Modal": {
      const values = Object.entries(descriptor.values ?? {}).map(([name, value]) => ({
        name,
        value,
      }));
      const interaction = base(ack, descriptor.customId, Object.values(descriptor.values ?? {}));
      return {
        ...interaction,
        isModalSubmit: () => true,
        data: { components: values },
      };
    }
    case "SlackAction":
      return undefined;
  }
};
