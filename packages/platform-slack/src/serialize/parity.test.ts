import { BotNode } from "@arona/core";
import { describe, expect, it } from "vite-plus/test";
import { actionIdOf, serializeBlocks, serializeModalView } from "./index";

const node = (tag: string, id = tag) => new BotNode(tag, id);

const textNode = (value: string) => {
  const leaf = new BotNode("#text", `text-${value}`, true);
  leaf.text = value;
  return leaf;
};

const content = (tag: "text" | "markdown", value: string, id: string = tag) => {
  const element = node(tag, id);
  element.append(textNode(value));
  return element;
};

const option = (id: string, value: string, label: string) => {
  const element = node("option", id);
  element.attrs.value = value;
  element.append(textNode(label));
  return element;
};

const rootWith = (...children: BotNode[]) => {
  const root = node("#root");
  const blocks = node("blocks");
  for (const child of children) blocks.append(child);
  root.append(blocks);
  return root;
};

describe("Slack parity blocks", () => {
  it("serializes headers, context and images", () => {
    const header = node("header", "header-text");
    header.append(textNode("Deploy report"));
    const context = node("context", "context-1");
    context.append(content("markdown", "*updated*", "context-markdown"));
    const contextImage = node("image", "context-image");
    contextImage.props.url = "https://example.com/icon.png";
    contextImage.props.altText = "icon";
    context.append(contextImage);

    const image = node("image", "image-1");
    image.props.url = "https://example.com/chart.png";
    image.props.altText = "chart";
    image.props.title = "Errors";

    expect(serializeBlocks(rootWith(header, context, image))).toEqual([
      {
        type: "header",
        block_id: "header-text",
        text: { type: "plain_text", text: "Deploy report", emoji: true },
      },
      {
        type: "context",
        block_id: "context-1",
        elements: [
          { type: "mrkdwn", text: "*updated*" },
          { type: "image", image_url: "https://example.com/icon.png", alt_text: "icon" },
        ],
      },
      {
        type: "image",
        block_id: "image-1",
        image_url: "https://example.com/chart.png",
        alt_text: "chart",
        title: { type: "plain_text", text: "Errors", emoji: true },
      },
    ]);
  });

  it("serializes actions with selects, overflow, date and time pickers", () => {
    const actions = node("actions", "actions-1");

    const select = node("select", "select-1");
    select.attrs.actionId = "character";
    select.attrs.placeholder = "Pick";
    select.attrs.initialValue = "2";
    select.append(option("option-1", "1", "One"));
    select.append(option("option-2", "2", "Two"));
    actions.append(select);

    const overflow = node("overflow", "overflow-1");
    overflow.attrs.actionId = "more";
    overflow.props.confirm = { text: "Sure?", confirm: "Yes", deny: "No", style: "danger" };
    overflow.append(option("overflow-option-1", "delete", "Delete"));
    actions.append(overflow);

    const date = node("datepicker", "date-1");
    date.attrs.actionId = "when";
    date.attrs.initialDate = "2026-12-06";
    actions.append(date);

    const time = node("timepicker", "time-1");
    time.attrs.actionId = "at";
    time.attrs.initialTime = "14:30";
    time.attrs.timezone = "Europe/London";
    actions.append(time);

    const [block] = serializeBlocks(rootWith(actions));
    expect(block).toEqual({
      type: "actions",
      block_id: "actions-1",
      elements: [
        {
          type: "static_select",
          action_id: "character",
          placeholder: { type: "plain_text", text: "Pick", emoji: true },
          options: [
            { text: { type: "plain_text", text: "One", emoji: true }, value: "1" },
            { text: { type: "plain_text", text: "Two", emoji: true }, value: "2" },
          ],
          initial_option: { text: { type: "plain_text", text: "Two", emoji: true }, value: "2" },
        },
        {
          type: "overflow",
          action_id: "more",
          options: [{ text: { type: "plain_text", text: "Delete", emoji: true }, value: "delete" }],
          confirm: {
            text: { type: "plain_text", text: "Sure?", emoji: true },
            confirm: { type: "plain_text", text: "Yes", emoji: true },
            deny: { type: "plain_text", text: "No", emoji: true },
            style: "danger",
          },
        },
        { type: "datepicker", action_id: "when", initial_date: "2026-12-06" },
        {
          type: "timepicker",
          action_id: "at",
          initial_time: "14:30",
          timezone: "Europe/London",
        },
      ],
    });
  });

  it("supports select and image section accessories", () => {
    const section = node("section", "section-select");
    section.append(content("text", "Pick one"));
    const select = node("select", "accessory-select");
    select.attrs.role = "accessory";
    select.attrs.actionId = "pick";
    select.append(option("pick-1", "a", "A"));
    section.append(select);

    const imageSection = node("section", "section-image");
    imageSection.append(content("markdown", "*logo*", "image-section-text"));
    const image = node("image", "accessory-image");
    image.attrs.role = "accessory";
    image.props.url = "https://example.com/logo.png";
    image.props.altText = "logo";
    imageSection.append(image);

    expect(serializeBlocks(rootWith(section, imageSection))).toEqual([
      {
        type: "section",
        block_id: "section-select",
        text: { type: "plain_text", text: "Pick one", emoji: true },
        accessory: {
          type: "static_select",
          action_id: "pick",
          options: [{ text: { type: "plain_text", text: "A", emoji: true }, value: "a" }],
        },
      },
      {
        type: "section",
        block_id: "section-image",
        text: { type: "mrkdwn", text: "*logo*" },
        accessory: {
          type: "image",
          image_url: "https://example.com/logo.png",
          alt_text: "logo",
        },
      },
    ]);
  });

  it("serializes inputs and modal views", () => {
    const modal = node("modal", "modal-1");
    modal.attrs.title = "Profile";
    modal.attrs.submit = "Save";
    modal.props.privateMetadata = '{"step":1}';

    const input = node("input", "input-name");
    input.attrs.label = "Name";
    input.attrs.hint = "Your display name";
    const textInput = node("textInput", "name");
    textInput.attrs.placeholder = "Ada";
    textInput.attrs.multiline = "";
    input.append(textInput);
    modal.append(input);

    const pickerInput = node("input", "input-date");
    pickerInput.attrs.label = "Start";
    pickerInput.attrs.optional = "";
    const date = node("datepicker", "start");
    pickerInput.append(date);
    modal.append(pickerInput);

    expect(serializeModalView(modal)).toEqual({
      type: "modal",
      title: { type: "plain_text", text: "Profile", emoji: true },
      callback_id: "modal-1",
      submit: { type: "plain_text", text: "Save", emoji: true },
      private_metadata: '{"step":1}',
      blocks: [
        {
          type: "input",
          block_id: "input-name",
          label: { type: "plain_text", text: "Name", emoji: true },
          hint: { type: "plain_text", text: "Your display name", emoji: true },
          element: {
            type: "plain_text_input",
            action_id: "name",
            placeholder: { type: "plain_text", text: "Ada", emoji: true },
            multiline: true,
          },
        },
        {
          type: "input",
          block_id: "input-date",
          label: { type: "plain_text", text: "Start", emoji: true },
          optional: true,
          element: { type: "datepicker", action_id: "start" },
        },
      ],
    });
    expect(actionIdOf(modal)).toBe("modal-1");
  });

  it("serializes multi-selects, external selects, radio groups and checkboxes", () => {
    const actions = node("actions", "actions-inputs");

    const multi = node("multiSelect", "multi-1");
    multi.attrs.actionId = "tags";
    multi.props.initialValues = ["a", "b"];
    multi.props.maxSelectedItems = 3;
    multi.append(option("multi-a", "a", "A"));
    multi.append(option("multi-b", "b", "B"));
    multi.append(option("multi-c", "c", "C"));
    actions.append(multi);

    const external = node("externalSelect", "external-1");
    external.attrs.actionId = "city";
    external.props.minQueryLength = 2;
    actions.append(external);

    const radio = node("radioGroup", "radio-1");
    radio.attrs.actionId = "plan";
    radio.attrs.initialValue = "pro";
    radio.append(option("radio-free", "free", "Free"));
    radio.append(option("radio-pro", "pro", "Pro"));
    actions.append(radio);

    const checkboxes = node("checkboxGroup", "checkbox-1");
    checkboxes.attrs.actionId = "features";
    checkboxes.props.initialValues = ["beta"];
    checkboxes.append(option("checkbox-beta", "beta", "Beta"));
    checkboxes.append(option("checkbox-ga", "ga", "GA"));
    actions.append(checkboxes);

    const [block] = serializeBlocks(rootWith(actions));
    expect(block).toEqual({
      type: "actions",
      block_id: "actions-inputs",
      elements: [
        {
          type: "multi_static_select",
          action_id: "tags",
          max_selected_items: 3,
          options: [
            { text: { type: "plain_text", text: "A", emoji: true }, value: "a" },
            { text: { type: "plain_text", text: "B", emoji: true }, value: "b" },
            { text: { type: "plain_text", text: "C", emoji: true }, value: "c" },
          ],
          initial_options: [
            { text: { type: "plain_text", text: "A", emoji: true }, value: "a" },
            { text: { type: "plain_text", text: "B", emoji: true }, value: "b" },
          ],
        },
        { type: "external_select", action_id: "city", min_query_length: 2 },
        {
          type: "radio_buttons",
          action_id: "plan",
          options: [
            { text: { type: "plain_text", text: "Free", emoji: true }, value: "free" },
            { text: { type: "plain_text", text: "Pro", emoji: true }, value: "pro" },
          ],
          initial_option: {
            text: { type: "plain_text", text: "Pro", emoji: true },
            value: "pro",
          },
        },
        {
          type: "checkboxes",
          action_id: "features",
          options: [
            { text: { type: "plain_text", text: "Beta", emoji: true }, value: "beta" },
            { text: { type: "plain_text", text: "GA", emoji: true }, value: "ga" },
          ],
          initial_options: [
            { text: { type: "plain_text", text: "Beta", emoji: true }, value: "beta" },
          ],
        },
      ],
    });
  });

  it("rejects invalid parity trees with a specific reason", () => {
    const header = node("header", "long-header");
    header.append(textNode("x".repeat(151)));
    expect(() => serializeBlocks(rootWith(header))).toThrow(/limit is 150/);

    const context = node("context", "empty-context");
    expect(() => serializeBlocks(rootWith(context))).toThrow(/at least one element/);

    const overflow = node("overflow", "too-many");
    for (let index = 0; index < 6; index++) {
      overflow.append(option(`overflow-${index}`, String(index), String(index)));
    }
    const actions = node("actions", "actions-overflow");
    actions.append(overflow);
    expect(() => serializeBlocks(rootWith(actions))).toThrow(/at most 5 Options/);

    const select = node("select", "missing-initial");
    select.attrs.initialValue = "missing";
    select.append(option("only", "present", "Present"));
    const selectActions = node("actions", "actions-select");
    selectActions.append(select);
    expect(() => serializeBlocks(rootWith(selectActions))).toThrow(/is not one of its Options/);

    const emptyInput = node("input", "empty-input");
    emptyInput.attrs.label = "Nothing";
    const modal = node("modal", "modal-invalid");
    modal.attrs.title = "Broken";
    modal.append(emptyInput);
    expect(() => serializeModalView(modal)).toThrow(/exactly one input element/);
  });
});
