import { Schema } from "effect";
import type { View } from "effect/ui";
import type { DiscordColor } from "../color";
import type {
  AttachmentData,
  ButtonInteraction,
  ChannelSelectMenuInteraction,
  MentionableSelectMenuInteraction,
  MessageAttachment,
  RoleSelectMenuInteraction,
  StringSelectMenuInteraction,
  TextInputStyle,
  UserSelectMenuInteraction,
} from "../model";
import type { ModalSubmitPayload } from "../types";
import * as Discord from "../vocabulary";

/* Attachments -------------------------------------------------------------- */

export type Attachment = AttachmentData;

let counter = 0;

/** Creates an upload descriptor and the `attachment://` URL that refers to it. */
export const createAttachment = (file: AttachmentData, name?: string) => {
  const fileName = name ?? `attachment-${++counter}`;
  return {
    data: { name: fileName, data: file } satisfies MessageAttachment,
    url: `attachment://${fileName}`,
  };
};

/* Layout ------------------------------------------------------------------- */

export interface ActionRowOptions<Msg, C extends View.Children<Msg>> {
  readonly children: C;
}

/** A row holding interactive components such as buttons and selects. */
export const ActionRow = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  { children }: ActionRowOptions<Msg, C>,
) => h.actionRow.children(children);

export interface ContainerProps {
  readonly accentColor?: DiscordColor;
  readonly spoiler?: boolean;
}

export interface ContainerOptions<Msg, C extends View.Children<Msg>> {
  readonly props?: ContainerProps;
  readonly children: C;
}

/** A Components V2 container, the top-level grouping element. */
export const Container = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  { props, children }: ContainerOptions<Msg, C>,
) =>
  h.container
    .attr("accentColor", props?.accentColor)
    .attr("spoiler", props?.spoiler ? "" : undefined)
    .children(children);

export interface FragmentOptions<Msg, C extends View.Children<Msg>> {
  readonly children: C;
}

/**
 * Groups renderer children without adding a Discord component.
 *
 * A message root renders one view, so a fragment is how a view returns several
 * top-level components such as a section, a container, and action rows.
 */
export const Fragment = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  { children }: FragmentOptions<Msg, C>,
) => h.fragment.children(children);

export interface SectionOptions<Msg, C extends View.Children<Msg>> {
  /** A button or thumbnail builder rendered as the section accessory. */
  readonly accessory: View.ElementBuilder<Msg, any, any, any, any>;
  readonly children: C;
}

/** A text section with one accessory, such as a button. */
export const Section = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  { accessory, children }: SectionOptions<Msg, C>,
) => h.section.children(children, accessory.attr("role", "accessory").key("accessory"));

export interface SeparatorProps {
  readonly divider?: boolean;
  readonly spacing?: number;
}

/** A visual separator between Components V2 elements. */
export const Separator = <Msg>(h: Discord.H<Msg>, props: SeparatorProps = {}) =>
  h.separator.attrs({
    divider: props.divider === false ? "false" : undefined,
    spacing: props.spacing?.toString(),
  });

/** A Discord text display. Children are rendered as markdown. */
export const Text = <Msg>(h: Discord.H<Msg>, ...content: View.Children<Msg>) =>
  h.text.children(...content);

/* Media -------------------------------------------------------------------- */

export interface CanvasProps {
  /** An SVG document rendered to PNG by the Node host at commit time. */
  readonly svg?: string;
  /** A pre-rendered image URL, usable in the Worker profile without Resvg. */
  readonly url?: string;
  readonly width?: number;
  readonly height?: number;
  readonly name?: string;
}

/** Renders an SVG as a PNG attachment inside a media gallery. */
export const Canvas = <Msg>(h: Discord.H<Msg>, props: CanvasProps) =>
  h.canvas
    .prop("svg", props.svg)
    .prop("url", props.url)
    .prop("width", props.width)
    .prop("height", props.height)
    .prop("name", props.name);

export interface FileProps {
  /** A local/uploaded attachment, supported by the Node profile. */
  readonly file?: Attachment;
  /** A remote file URL, supported by both profiles. */
  readonly url?: string;
  readonly name?: string;
  readonly spoiler?: boolean;
}

/** A file attachment displayed as a Components V2 file component. */
export const File = <Msg>(h: Discord.H<Msg>, props: FileProps) =>
  h.file
    .prop("file", props.file)
    .prop("url", props.url)
    .prop("name", props.name)
    .prop("spoiler", props.spoiler);

export type MediaSource =
  | { readonly url: string }
  | { readonly file: Attachment; readonly name?: string };

export type MediaProps = MediaSource & {
  readonly description?: string;
  readonly spoiler?: boolean;
};

/** One image or video in a gallery. */
export const Media = <Msg>(h: Discord.H<Msg>, props: MediaProps) =>
  ("url" in props
    ? h.media.prop("url", props.url)
    : h.media.prop("file", props.file).prop("name", props.name)
  )
    .prop("description", props.description)
    .prop("spoiler", props.spoiler);

export interface GalleryOptions<Msg, C extends View.Children<Msg>> {
  readonly children: C;
}

/** A gallery of media items. */
export const Gallery = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  { children }: GalleryOptions<Msg, C>,
) => h.gallery.children(children);

export type ThumbnailSource =
  | { readonly url: string }
  | { readonly file: Attachment; readonly name?: string };

export type ThumbnailProps = ThumbnailSource & {
  readonly description?: string;
  readonly spoiler?: boolean;
};

/** A thumbnail, usually the accessory of a section. */
export const Thumbnail = <Msg>(h: Discord.H<Msg>, props: ThumbnailProps) =>
  ("url" in props
    ? h.thumbnail.prop("url", props.url)
    : h.thumbnail.prop("file", props.file).prop("name", props.name)
  )
    .prop("description", props.description)
    .prop("spoiler", props.spoiler);

/* Buttons ------------------------------------------------------------------ */

export type ButtonStyleName = "Primary" | "Secondary" | "Success" | "Danger";

export interface ButtonOptions<Msg, C extends View.Children<Msg>> {
  readonly style?: ButtonStyleName;
  readonly disabled?: boolean;
  /** Sends a message when Discord reports a click. */
  readonly onClick?: View.Handler<Msg, ButtonInteraction>;
  readonly children: C;
}

/**
 * An interactive button.
 *
 * A button is a pure element builder, not a headless component: a section
 * accessory has to be an element, and a builder can be used inline anywhere.
 */
export const Button = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  options: ButtonOptions<Msg, C>,
) => {
  const base = h.button
    .attr("style", options.style)
    .attr("disabled", options.disabled ? "" : undefined);
  return options.onClick === undefined
    ? base.children(options.children)
    : base.on("click", options.onClick).children(options.children);
};

export interface LinkButtonOptions<Msg, C extends View.Children<Msg>> {
  readonly url: string;
  readonly disabled?: boolean;
  readonly children: C;
}

/** A button that opens a URL. */
export const LinkButton = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  { url, disabled, children }: LinkButtonOptions<Msg, C>,
) =>
  h.linkButton
    .prop("url", url)
    .prop("disabled", disabled ?? false)
    .children(children);

/* Selects ------------------------------------------------------------------ */

export interface OptionProps {
  readonly value: string;
  readonly label?: string;
  readonly description?: string;
  readonly selected?: boolean;
  readonly emoji?: unknown;
}

/** One option of a string select menu. */
export const Option = <Msg>(h: Discord.H<Msg>, props: OptionProps) => {
  let option = h.option.prop("value", props.value);
  if (props.label !== undefined) option = option.prop("label", props.label);
  if (props.description !== undefined) {
    option = option.prop("description", props.description);
  }
  if (props.selected !== undefined) option = option.prop("selected", props.selected);
  if (props.emoji !== undefined) option = option.prop("emoji", props.emoji);
  return option.children(props.label ?? props.value);
};

const SelectProps = Schema.Struct({
  placeholder: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
  minValues: Schema.optional(Schema.Finite),
  maxValues: Schema.optional(Schema.Finite),
  required: Schema.optional(Schema.Boolean),
  name: Schema.optional(Schema.String),
});

const selectComponent = Discord.component({
  name: "Select",
  props: SelectProps,
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  parts: (p) => ({
    select: p.part("select", (builder) =>
      builder
        .attr("placeholder", p.props.placeholder)
        .attr("disabled", p.props.disabled ? "" : undefined)
        .attr("minValues", p.props.minValues?.toString())
        .attr("maxValues", p.props.maxValues?.toString())
        .attr(
          "required",
          p.props.required === undefined ? undefined : p.props.required ? "" : "false",
        )
        .attr("name", p.props.name),
    ),
  }),
});

export interface SelectOptions<Msg, C extends View.Children<Msg>> {
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly required?: boolean;
  readonly name?: string;
  /** Sends a message with the interaction when the selection changes. */
  readonly onChange?: View.Handler<Msg, StringSelectMenuInteraction>;
  readonly children: C;
}

/** A string select menu. */
export const Select = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  options: SelectOptions<Msg, C>,
) =>
  selectComponent(h, {
    props: {
      placeholder: options.placeholder,
      disabled: options.disabled,
      minValues: options.minValues,
      maxValues: options.maxValues,
      required: options.required,
      name: options.name,
    },
    view: (select) => {
      const base = select.select(h.select);
      return options.onChange === undefined
        ? base.children(options.children)
        : base.on("change", options.onChange).children(options.children);
    },
  });

/** Shared options for the auto-populated select menu variants. */
export interface AutoSelectOptions<Msg, C extends View.Children<Msg>, Interaction> {
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly minValues?: number;
  readonly maxValues?: number;
  /** Whether the select must be answered in a modal. */
  readonly required?: boolean;
  readonly name?: string;
  /** Sends a message with the interaction when the selection changes. */
  readonly onChange?: View.Handler<Msg, Interaction>;
  readonly children?: C;
}

/** Attributes every auto-populated select menu shares. */
const selectAttrs = (
  options: AutoSelectOptions<any, any, any>,
): Record<string, string | undefined> => ({
  placeholder: options.placeholder,
  disabled: options.disabled ? "" : undefined,
  minValues: options.minValues?.toString(),
  maxValues: options.maxValues?.toString(),
  required: options.required === undefined ? undefined : options.required ? "" : "false",
  name: options.name,
});

/** Attaches children and the change handler to a configured select builder. */
const selectView = <
  Msg,
  Builder extends {
    children(children: any): Builder;
    on(event: "change", handler: any): Builder;
  },
>(
  builder: Builder,
  options: AutoSelectOptions<Msg, any, any>,
) => {
  const withChildren =
    options.children === undefined ? builder : builder.children(options.children);
  return options.onChange === undefined
    ? withChildren
    : withChildren.on("change", options.onChange);
};

export interface UserSelectOptions<Msg, C extends View.Children<Msg>> extends AutoSelectOptions<
  Msg,
  C,
  UserSelectMenuInteraction
> {
  readonly defaultUsers?: ReadonlyArray<string>;
}

/** A select menu for guild members. */
export const UserSelect = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  options: UserSelectOptions<Msg, C>,
) =>
  selectView(
    h.userSelect.prop("defaultUsers", options.defaultUsers).attrs(selectAttrs(options)),
    options,
  );

export interface RoleSelectOptions<Msg, C extends View.Children<Msg>> extends AutoSelectOptions<
  Msg,
  C,
  RoleSelectMenuInteraction
> {
  readonly defaultRoles?: ReadonlyArray<string>;
}

/** A select menu for guild roles. */
export const RoleSelect = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  options: RoleSelectOptions<Msg, C>,
) =>
  selectView(
    h.roleSelect.prop("defaultRoles", options.defaultRoles).attrs(selectAttrs(options)),
    options,
  );

export interface MentionableSelectOptions<
  Msg,
  C extends View.Children<Msg>,
> extends AutoSelectOptions<Msg, C, MentionableSelectMenuInteraction> {
  readonly defaultUsers?: ReadonlyArray<string>;
  readonly defaultRoles?: ReadonlyArray<string>;
}

/** A select menu for members and roles. */
export const MentionableSelect = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  options: MentionableSelectOptions<Msg, C>,
) =>
  selectView(
    h.mentionableSelect
      .prop("defaultUsers", options.defaultUsers)
      .prop("defaultRoles", options.defaultRoles)
      .attrs(selectAttrs(options)),
    options,
  );

export interface ChannelSelectOptions<Msg, C extends View.Children<Msg>> extends AutoSelectOptions<
  Msg,
  C,
  ChannelSelectMenuInteraction
> {
  readonly channelTypes?: ReadonlyArray<number>;
  readonly defaultChannels?: ReadonlyArray<string>;
}

/** A select menu for channels. */
export const ChannelSelect = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  options: ChannelSelectOptions<Msg, C>,
) =>
  selectView(
    h.channelSelect
      .prop("channelTypes", options.channelTypes)
      .prop("defaultChannels", options.defaultChannels)
      .attrs(selectAttrs(options)),
    options,
  );

/* Modals ------------------------------------------------------------------- */

const ModalProps = Schema.Struct({
  title: Schema.String,
  customId: Schema.optional(Schema.String),
});

const modalComponent = Discord.component({
  name: "Modal",
  props: ModalProps,
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  parts: (p) => ({
    modal: p.part("modal", (builder) => {
      return builder.attr("title", p.props.title).attr("customId", p.props.customId);
    }),
  }),
});

export type TextInputStyleName = "Short" | "Paragraph";

export interface TextInputProps {
  /** The key the submitted value is exposed under. */
  readonly name?: string;
  readonly customId?: string;
  readonly style?: TextInputStyleName | TextInputStyle;
  readonly value?: string;
  readonly placeholder?: string;
  readonly required?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
}

/** One text input inside a modal label. */
export const TextInput = <Msg>(h: Discord.H<Msg>, props: TextInputProps) =>
  h.textInput
    .attr("customId", props.customId)
    .prop("name", props.name)
    .prop("style", props.style)
    .prop("value", props.value)
    .prop("placeholder", props.placeholder)
    .prop("required", props.required)
    .prop("minLength", props.minLength)
    .prop("maxLength", props.maxLength);

export interface ModalOptions<Msg, C extends View.Children<Msg>> {
  readonly title: string;
  readonly customId?: string;
  /** Receives the submitted values, keyed by each input's `name`. */
  readonly onSubmit?: View.Handler<Msg, ModalSubmitPayload>;
  readonly children: C;
}

/**
 * A modal. Rendering it asks Discord to show it on the interaction that led to
 * this render; removing it from the view closes nothing, because Discord owns
 * the modal once shown.
 */
export const Modal = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  options: ModalOptions<Msg, C>,
) =>
  modalComponent(h, {
    props: { title: options.title, customId: options.customId },
    view: (modal) => {
      const base = modal.modal(h.modal);
      return options.onSubmit === undefined
        ? base.children(options.children)
        : base.on("submit", options.onSubmit).children(options.children);
    },
  });

export interface LabelOptions<Msg, C extends View.Children<Msg>> {
  readonly label: string;
  readonly description?: string;
  /** Exactly one field component. */
  readonly children: C;
}

/** Groups a field with its label and optional description. */
export const Label = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  options: LabelOptions<Msg, C>,
) =>
  h.label
    .attr("label", options.label)
    .attr("description", options.description)
    .children(options.children);

export interface CheckboxProps {
  /** The key the submitted value is exposed under. */
  readonly name?: string;
  readonly customId?: string;
  readonly defaultChecked?: boolean;
}

/** A single checkbox, used inside a modal. */
export const Checkbox = <Msg>(h: Discord.H<Msg>, props: CheckboxProps) =>
  h.checkbox
    .attr("customId", props.customId)
    .prop("name", props.name)
    .prop("default", props.defaultChecked);

export interface CheckboxGroupOptions<Msg, C extends View.Children<Msg>> {
  readonly name?: string;
  readonly customId?: string;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly required?: boolean;
  readonly children: C;
}

/** One option of a checkbox group. Uses the same shape as a select option. */
export const CheckboxOption = Option;

/** A multi-select group of checkboxes, used inside a modal. */
export const CheckboxGroup = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  options: CheckboxGroupOptions<Msg, C>,
) =>
  h.checkboxGroup
    .attr("customId", options.customId)
    .attr("name", options.name)
    .attr("minValues", options.minValues?.toString())
    .attr("maxValues", options.maxValues?.toString())
    .attr("required", options.required === undefined ? undefined : options.required ? "" : "false")
    .children(options.children);

export interface RadioGroupOptions<Msg, C extends View.Children<Msg>> {
  readonly name?: string;
  readonly customId?: string;
  readonly required?: boolean;
  readonly children: C;
}

/** One option of a radio group. Uses the same shape as a select option. */
export const RadioOption = Option;

/** A single-choice group of radio options, used inside a modal. */
export const RadioGroup = <Msg, C extends View.Children<Msg>>(
  h: Discord.H<Msg>,
  options: RadioGroupOptions<Msg, C>,
) =>
  h.radioGroup
    .attr("customId", options.customId)
    .attr("name", options.name)
    .attr("required", options.required === undefined ? undefined : options.required ? "" : "false")
    .children(options.children);

export type FileUploadType = "audio" | "image" | "video" | `.${string}`;

export interface FileUploadProps {
  readonly name?: string;
  readonly customId?: string;
  readonly minValues?: number;
  readonly maxValues?: number;
  readonly fileTypes?: ReadonlyArray<FileUploadType>;
  readonly required?: boolean;
}

/** A file upload field, used inside a modal. */
export const FileUpload = <Msg>(h: Discord.H<Msg>, props: FileUploadProps) =>
  h.fileUpload
    .attr("customId", props.customId)
    .attr("name", props.name)
    .prop("minValues", props.minValues)
    .prop("maxValues", props.maxValues)
    .prop("fileTypes", props.fileTypes)
    .attr("required", props.required === undefined ? undefined : props.required ? "" : "false");

export type { AccentColor, DiscordColor } from "../color";
