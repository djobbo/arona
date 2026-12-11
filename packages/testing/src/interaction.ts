import { Schema } from "effect";
import { jsonOf } from "./json";

/**
 * A platform-neutral description of one user interaction.
 *
 * Recorders store this shape rather than a live SDK interaction object, whose
 * reply methods are effects and cannot be serialized. Each platform harness
 * turns a descriptor back into the interaction its host dispatches.
 */
export const ButtonInteraction = Schema.TaggedStruct("Button", {
  customId: Schema.String,
});

export const SelectInteraction = Schema.TaggedStruct("Select", {
  customId: Schema.String,
  values: Schema.Array(Schema.String),
});

export const ModalInteraction = Schema.TaggedStruct("Modal", {
  customId: Schema.String,
  values: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

export const SlackActionInteraction = Schema.TaggedStruct("SlackAction", {
  actionId: Schema.String,
  value: Schema.optional(Schema.String),
});

export const InteractionDescriptor = Schema.Union([
  ButtonInteraction,
  SelectInteraction,
  ModalInteraction,
  SlackActionInteraction,
]);

export type InteractionDescriptor = typeof InteractionDescriptor.Type;

/** The platform-neutral interaction tag. */
export type InteractionTag = InteractionDescriptor["_tag"];

/** A descriptor as the JSON stored in a recorded timeline. */
export const interactionJson = (interaction: InteractionDescriptor): Schema.Json =>
  jsonOf(interaction);
