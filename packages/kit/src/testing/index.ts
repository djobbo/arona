import { Data, Effect, Option } from "effect";
import { type DiscordHost, type DiscordMessageError } from "@arona/platform-discord";
import { fakeButtonInteraction } from "@arona/platform-discord/testing";
import type { SlackHost } from "@arona/platform-slack";
import { fakeAction } from "@arona/platform-slack/testing";

/**
 * Fake-channel helpers for tests and playgrounds.
 *
 * The helpers find a rendered control by its visible label, so a test asserts
 * the same text a user reads rather than an internal id. A missing control is
 * a typed failure, never a silent `false`.
 */

/** The part of a rendered node the helpers read. */
export interface RenderedNode {
  readonly tag: string;
  readonly customId: string | null;
  readonly isText: boolean;
  readonly text: string;
  textContent(): string;
}

/** A host that exposes its rendered node tree. */
export interface RenderedHost {
  nodes(): ReadonlyArray<RenderedNode>;
}

export class KitHarnessError extends Data.TaggedError("KitHarnessError")<{
  readonly message: string;
}> {}

/** The inner text of every text node in document order. */
export const texts = (host: RenderedHost): ReadonlyArray<string> =>
  host
    .nodes()
    .filter((node) => node.isText && node.text.length > 0)
    .map((node) => node.text);

/** The first button whose visible text is exactly `label`. */
export const findButton = (host: RenderedHost, label: string): Option.Option<RenderedNode> =>
  Option.fromUndefinedOr(
    host.nodes().find((node) => node.tag === "button" && node.textContent() === label),
  );

const requireButton = (
  host: RenderedHost,
  label: string,
): Effect.Effect<RenderedNode, KitHarnessError> =>
  Effect.fromOption(
    findButton(host, label),
    () => new KitHarnessError({ message: `No button labelled "${label}"` }),
  );

const idOf = (node: RenderedNode, label: string): Effect.Effect<string, KitHarnessError> =>
  node.customId === null
    ? new KitHarnessError({ message: `Button "${label}" was not committed with an id` })
    : Effect.succeed(node.customId);

/** Clicks a Discord button by its visible label. */
export const clickDiscord = (
  host: DiscordHost,
  label: string,
): Effect.Effect<boolean, KitHarnessError | DiscordMessageError> =>
  Effect.gen(function* () {
    const node = yield* requireButton(host, label);
    const customId = yield* idOf(node, label);
    return yield* host.dispatchInteraction(fakeButtonInteraction(customId));
  });

/** Clicks a Slack button by its visible label. */
export const clickSlack = (
  host: SlackHost,
  label: string,
): Effect.Effect<boolean, KitHarnessError> =>
  Effect.gen(function* () {
    const node = yield* requireButton(host, label);
    const customId = yield* idOf(node, label);
    return yield* host.dispatchInteraction(fakeAction(customId).payload);
  });
