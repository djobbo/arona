import { type BotNode, type MessageSession } from "@arona/core";
import type { DiscordHost } from "@arona/platform-discord";
import type { SlackHost } from "@arona/platform-slack";
import type { SeededRandom } from "./prng";

/** A fixed timestamp so fixtures never depend on the wall clock. */
export const FIXED_NOW = 1_700_000_000_000;

const words = [
  "deploy",
  "build",
  "review",
  "release",
  "status",
  "queue",
  "render",
  "session",
  "retry",
  "resume",
];

/** A deterministic phrase, so two runs with one seed build the same payload. */
export const phrase = (random: SeededRandom, count: number): string => {
  const parts: Array<string> = [];
  for (let index = 0; index < count; index++) {
    parts.push(words[random.int(words.length)] ?? "session");
  }
  return parts.join(" ");
};

/** A session fixture with the shape a mounted message stores. */
export const sessionFixture = (id: string, random?: SeededRandom): MessageSession => ({
  id,
  version: 0,
  status: "active",
  component: "Bench",
  build: "bench",
  props: {
    label: random === undefined ? "fixture" : phrase(random, 4),
    count: random === undefined ? 1 : random.int(100),
  },
  ephemeral: false,
  createdAt: FIXED_NOW,
  updatedAt: FIXED_NOW,
});

/**
 * Builds the Discord tree the renderer would commit: containers with text,
 * action rows and buttons. Roughly nine nodes per section.
 */
export const buildDiscordTree = (
  host: DiscordHost,
  random: SeededRandom,
  sections: number,
): void => {
  const container = host.createElement("container");
  host.setProp(container, "accentColor", "Blue");
  host.container.append(container);
  for (let section = 0; section < sections; section++) {
    const text = host.createElement("text");
    text.append(host.createText(`${section}: ${phrase(random, 6)}`));
    container.append(text);

    if (section % 4 === 0) {
      const separator = host.createElement("separator");
      host.setProp(separator, "divider", "true");
      container.append(separator);
    }

    const row = host.createElement("actionRow");
    container.append(row);
    for (let button = 0; button < 3; button++) {
      const node = host.createElement("button");
      host.setProp(node, "customId", `open-${section}-${button}`);
      host.setProp(node, "style", "Primary");
      host.setProp(node, "label", `Open ${button}`);
      node.append(host.createText(`Open ${button}`));
      row.append(node);
    }
  }
};

/** Builds the Slack tree the renderer would commit: sections and action rows. */
export const buildSlackTree = (host: SlackHost, random: SeededRandom, sections: number): void => {
  for (let section = 0; section < sections; section++) {
    const block = host.createElement("section");
    const text = host.createElement("text");
    text.append(host.createText(`${section}: ${phrase(random, 6)}`));
    block.append(text);
    host.container.append(block);

    const actions = host.createElement("actions");
    for (let button = 0; button < 2; button++) {
      const node = host.createElement("button");
      host.setProp(node, "customId", `slack-${section}-${button}`);
      host.setProp(node, "style", "primary");
      node.append(host.createText(`Open ${button}`));
      actions.append(node);
    }
    host.container.append(actions);
  }
};

/** Counts a tree in pre-order without building a list. */
export const countNodes = (node: BotNode): number => {
  let total = 1;
  for (const child of node.children) total += countNodes(child);
  return total;
};
