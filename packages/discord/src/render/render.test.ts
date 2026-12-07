import { Controllables, type Controllable } from "@arona/core";
import { Command, UiSchema } from "effect/ui";
import { Context, Effect, Layer, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { ActionRow, Button, Container, Section, Text, Thumbnail } from "../components";
import { mountMessage, mountMessageScoped } from "./index";
import { FakeChannel, fakeButtonInteraction, findButtonCustomId, findComponent } from "../testing";
import type { DiscordMessageRoot } from "../host/root";
import * as Discord from "../vocabulary";

const CounterMessage = UiSchema.TaggedEnum({ ClickedIncrement: {} });

const Counter = Discord.component({
  name: "Counter",
  model: Schema.Struct({ count: Schema.Finite }),
  message: CounterMessage,
}).make({
  init: () => ({ count: 0 }),
  update: { ClickedIncrement: ($) => $.evolve({ count: (n) => n + 1 }) },
  view: (h, model) =>
    Container(h, {
      children: [
        Text(h, `# Step: ${model.count}`),
        ActionRow(h, {
          children: [
            Button(h, {
              style: "Primary",
              onClick: CounterMessage.ClickedIncrement(),
              children: ["+"],
            }),
          ],
        }),
      ],
    }),
});

describe("mountMessage", () => {
  it.effect("sends a Components V2 message and re-renders on interaction", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { message, root } = yield* mountMessage(channel.asRef(), Counter, {});

      expect(message.id).toBe("message");
      expect(channel.sent).toHaveLength(1);
      const payload = channel.sent[0] as { components: unknown[]; flags: number };
      expect(payload.components.length).toBeGreaterThan(0);

      const text = findComponent(payload, (component) => component.type === 10);
      expect(text?.content).toBe("# Step: 0");

      const customId = findButtonCustomId(payload);
      const interaction = fakeButtonInteraction(customId);
      yield* root.interactionListener(interaction);

      expect(interaction.deferred).toBe(true);
      expect(channel.edits).toHaveLength(1);
      const edited = findComponent(channel.edits[0], (component) => component.type === 10);
      expect(edited?.content).toBe("# Step: 1");

      yield* root.close;
    }),
  );

  it.effect("paints a historical state by editing the message", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      let control: Controllable | undefined;
      const { root } = yield* mountMessage(channel.asRef(), Counter, {}).pipe(
        Effect.provideService(Controllables, {
          enabled: true,
          register: (registered) => {
            control = registered;
            return () => {};
          },
        }),
      );

      const paint = control?.paint;
      expect(paint).toBeDefined();
      if (paint === undefined) throw new Error("missing control paint");
      yield* paint(() => ({ model: { count: 7 } }));

      const payload = channel.edits.at(-1);
      expect(findComponent(payload, (component) => component.type === 10)?.content).toBe(
        "# Step: 7",
      );
      expect(findComponent(payload, (component) => component.type === 2)?.disabled).toBe(true);

      yield* root.close;
    }),
  );

  it.effect("closes a scoped message when its Scope ends", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      let handle: DiscordMessageRoot | undefined;

      yield* Effect.scoped(
        Effect.gen(function* () {
          const { root } = yield* mountMessageScoped(channel.asRef(), Counter, {});
          handle = root;
          expect(root.closed).toBe(false);
        }),
      );

      expect(handle?.closed).toBe(true);
    }),
  );

  it.effect("closes explicitly and idempotently", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountMessage(channel.asRef(), Counter, {});

      expect(root.closed).toBe(false);
      yield* root.close;
      yield* root.close;
      expect(root.closed).toBe(true);
    }),
  );

  it.effect("renders sections with an accessory button", () =>
    Effect.gen(function* () {
      const App = Discord.component({
        name: "SectionApp",
        model: Schema.Struct({}),
        message: Schema.Never,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) =>
          Container(h, {
            children: [
              Section(h, {
                accessory: Button(h, { children: ["Open"] }),
                children: [Text(h, "Section body")],
              }),
            ],
          }),
      });

      const channel = new FakeChannel();
      yield* mountMessage(channel.asRef(), App, {});
      const section = findComponent(channel.sent[0], (component) => component.type === 9);
      expect(section).toBeDefined();
      expect(section?.accessory).toMatchObject({ type: 2, label: "Open" });
    }),
  );

  it.effect("skips empty messages by sending an invisible content fallback", () =>
    Effect.gen(function* () {
      const Empty = Discord.component({
        name: "Empty",
        model: Schema.Struct({}),
        message: Schema.Never,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.container,
      });

      const channel = new FakeChannel();
      yield* mountMessage(channel.asRef(), Empty, {});
      const payload = channel.sent[0] as { content?: string; components: unknown[] };
      expect(payload.components).toEqual([]);
      expect(payload.content).toBe("​");
    }),
  );

  it.effect("adds attachments to the payload", () =>
    Effect.gen(function* () {
      const App = Discord.component({
        name: "MediaApp",
        model: Schema.Struct({}),
        message: Schema.Never,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) =>
          Container(h, {
            children: [
              Section(h, {
                accessory: Thumbnail(h, {
                  file: Buffer.from("image"),
                  name: "thumb.png",
                }),
                children: [Text(h, "With thumbnail")],
              }),
            ],
          }),
      });

      const channel = new FakeChannel();
      yield* mountMessage(channel.asRef(), App, {});
      const payload = channel.sent[0] as { files: unknown[] };
      expect(payload.files).toHaveLength(1);
    }),
  );
});

describe("Effect services", () => {
  it.live("provides a layer to commands run by the component", () =>
    Effect.gen(function* () {
      class Greeting extends Context.Service<Greeting, { readonly value: string }>()("Greeting") {}

      const LoadedMessage = UiSchema.TaggedEnum({
        Loaded: { value: Schema.String },
      });

      class LoadGreeting extends Command.Service<LoadGreeting>()("test/LoadGreeting", {
        args: {},
        success: LoadedMessage,
        error: Schema.Never,
      }) {
        static readonly layer = this.toLayer(
          Effect.gen(function* () {
            const greeting = yield* Greeting;
            return () => Effect.succeed(LoadedMessage.Loaded({ value: greeting.value }));
          }),
        );
      }

      const App = Discord.component({
        name: "ServiceApp",
        model: Schema.Struct({ value: Schema.String }),
        message: LoadedMessage,
      }).make({
        init: ($) => $.set({ value: "loading" }).run(LoadGreeting.make({})),
        update: { Loaded: ($, message) => $.set({ value: message.value }) },
        view: (h, model) => Container(h, { children: [Text(h, model.value)] }),
      });

      const channel = new FakeChannel();
      yield* mountMessage(
        channel.asRef(),
        App,
        {},
        {
          layer: LoadGreeting.layer.pipe(
            Layer.provide(Layer.succeed(Greeting, { value: "hello" })),
          ),
        },
      );

      yield* Effect.sleep("10 millis");
      const text = findComponent(channel.edits[0] ?? channel.sent[0], (c) => c.type === 10);
      expect(text?.content).toBe("hello");
    }),
  );
});
