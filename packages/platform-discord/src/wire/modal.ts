import type { DiscordAttachment, DiscordInteraction } from "../model";
import type { DiscordNode } from "../node";
import type { ModalSubmitValues } from "../types";

const modalFieldTags = new Set([
  "textInput",
  "select",
  "userSelect",
  "roleSelect",
  "mentionableSelect",
  "channelSelect",
  "checkbox",
  "checkboxGroup",
  "radioGroup",
  "fileUpload",
]);

export const isModalField = (node: DiscordNode): boolean => modalFieldTags.has(node.tag);

export const inputCustomId = (node: DiscordNode): string =>
  node.customId ?? stringValue(node, "customId") ?? node.id;

const fieldName = (node: DiscordNode): string => stringValue(node, "name") ?? inputCustomId(node);

const stringValue = (node: DiscordNode, name: string): string | undefined => {
  const found = node.props[name] ?? node.attrs[name];
  if (typeof found === "string") return found;
  if (typeof found === "number" || typeof found === "boolean") return String(found);
  return undefined;
};

const collectionKeys = (
  collection: { keys(): IterableIterator<string> } | null | undefined,
): string[] => (collection ? [...collection.keys()] : []);

const collectModalFields = (node: DiscordNode): DiscordNode[] => {
  const fields: DiscordNode[] = [];
  for (const child of node.children) {
    if (child.tag === "label") {
      fields.push(...child.children.filter(isModalField));
    }
  }
  return fields;
};

/** Reads the submitted values of a modal by the names its fields declared. */
export const modalValues = (
  node: DiscordNode,
  interaction: DiscordInteraction,
): ModalSubmitValues => {
  const values: Record<string, string> = {};
  const selections: Record<string, ReadonlyArray<string>> = {};
  const mentionables: Record<
    string,
    {
      users: ReadonlyArray<string>;
      members: ReadonlyArray<string>;
      roles: ReadonlyArray<string>;
    }
  > = {};
  const checkboxes: Record<string, boolean> = {};
  const radioGroups: Record<string, string> = {};
  const files: Record<string, ReadonlyArray<DiscordAttachment>> = {};

  for (const field of collectModalFields(node)) {
    const key = fieldName(field);
    const customId = inputCustomId(field);

    switch (field.tag) {
      case "textInput":
        values[key] = interaction.fields.getTextInputValue(customId);
        break;
      case "select":
        selections[key] = interaction.fields.getStringSelectValues(customId);
        break;
      case "userSelect":
        selections[key] = collectionKeys(interaction.fields.getSelectedUsers(customId, false));
        break;
      case "roleSelect":
        selections[key] = collectionKeys(interaction.fields.getSelectedRoles(customId, false));
        break;
      case "channelSelect":
        selections[key] = collectionKeys(interaction.fields.getSelectedChannels(customId, false));
        break;
      case "mentionableSelect": {
        const selected = interaction.fields.getSelectedMentionables(customId, false);
        mentionables[key] = {
          users: collectionKeys(selected?.users),
          members: collectionKeys(selected?.members),
          roles: collectionKeys(selected?.roles),
        };
        break;
      }
      case "checkbox":
        checkboxes[key] = interaction.fields.getCheckbox(customId);
        break;
      case "checkboxGroup":
        selections[key] = interaction.fields.getCheckboxGroup(customId);
        break;
      case "radioGroup":
        radioGroups[key] = interaction.fields.getRadioGroup(customId, false) ?? "";
        break;
      case "fileUpload": {
        const uploaded = interaction.fields.getUploadedFiles(customId, false);
        files[key] = uploaded ? [...uploaded.values()] : [];
        break;
      }
    }
  }

  return { values, selections, mentionables, checkboxes, radioGroups, files };
};

/** Collects every modal in a rendered tree. */
export const collectModals = (root: DiscordNode): DiscordNode[] => {
  const out: DiscordNode[] = [];
  for (const node of root.descendants()) {
    if (node.tag === "modal") out.push(node);
  }
  return out;
};
