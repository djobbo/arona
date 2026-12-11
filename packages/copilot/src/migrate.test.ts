import { readFileSync } from "node:fs";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { sketchCases } from "../fixtures/sketches";
import { SketchUnsupported, SpecInvalid } from "./errors";
import { migrateSketch } from "./migrate";

const fixture = (file: string): string =>
  readFileSync(new URL(`../fixtures/${file}`, import.meta.url), "utf8");

const pollSketch = `client.on("interactionCreate", async (interaction) => {
  if (!interaction.isStringSelectMenu()) return;
  if (interaction.customId !== "release-poll") return;
  await interaction.update({ content: "Thanks for voting" });
});

const menu = new StringSelectMenuBuilder()
  .setCustomId("release-poll")
  .setPlaceholder("Which release should ship next?")
  .setMinValues(1)
  .setMaxValues(1)
  .addOptions(
    new StringSelectMenuOptionBuilder().setLabel("Release A").setValue("a"),
    new StringSelectMenuOptionBuilder().setLabel("Release B").setValue("b")
  );`;

const paginationSketch = `client.on("interactionCreate", async (interaction) => {
  if (!interaction.isButton()) return;
  if (interaction.customId === "results:prev") {
    await interaction.update({ content: "page 1" });
  }
  if (interaction.customId === "results:next") {
    await interaction.update({ content: "page 3" });
  }
});`;

const sixFieldForm = `const modal = new ModalBuilder().setCustomId("long").setTitle("Long form");
${Array.from({ length: 6 }, (_value, index) => `const field${index} = new TextInputBuilder().setCustomId("field_${index}").setLabel("Field ${index}");`).join("\n")}`;

describe("handler sketch migration", () => {
  it.effect("regenerates every migrated fixture byte for byte", () =>
    Effect.gen(function* () {
      for (const entry of sketchCases) {
        const output = yield* migrateSketch({
          framework: entry.framework,
          sketch: entry.sketch,
          name: entry.name,
        });
        expect(output.code, entry.file).toBe(fixture(entry.file));
      }
    }),
  );

  it.effect("maps an approve/deny pair to the approval pattern", () =>
    Effect.gen(function* () {
      const output = yield* migrateSketch({
        framework: "discord.js",
        sketch: sketchCases[0]!.sketch,
        name: "DeployApproval",
      });
      expect(output.pattern).toBe("approval");
      expect(output.spec.pattern).toBe("approval");
      if (output.spec.pattern !== "approval") return;
      expect(output.spec.approveLabel).toBe("Approve");
      expect(output.spec.denyLabel).toBe("Deny");
      expect(output.unmapped.some((note) => note.includes("Who may approve"))).toBe(true);
    }),
  );

  it.effect("maps modal text inputs to a form with their labels and limits", () =>
    Effect.gen(function* () {
      const output = yield* migrateSketch({
        framework: "discord.js",
        sketch: sketchCases[1]!.sketch,
        name: "FeedbackForm",
      });
      expect(output.pattern).toBe("form");
      if (output.spec.pattern !== "form") return;
      expect(output.spec.fields.map((field) => field.kind)).toEqual(["text", "paragraph"]);
      const [summary, details] = output.spec.fields;
      if (summary?.kind !== "text" || details?.kind !== "paragraph") return;
      expect(summary.name).toBe("summary");
      expect(summary.required).toBe(true);
      expect(details.maxLength).toBe(1_000);
    }),
  );

  it.effect("maps a Bolt command and increment action to a counter", () =>
    Effect.gen(function* () {
      const output = yield* migrateSketch({
        framework: "bolt",
        sketch: sketchCases[2]!.sketch,
        name: "Counter",
      });
      expect(output.pattern).toBe("counter");
      expect(output.code).toContain('SlashCommand.make("counter"');
      expect(output.unmapped.some((note) => note.includes("deferred replies"))).toBe(true);
    }),
  );

  it.effect("maps a select menu to a poll", () =>
    Effect.gen(function* () {
      const output = yield* migrateSketch({ framework: "discord.js", sketch: pollSketch });
      expect(output.pattern).toBe("poll");
      if (output.spec.pattern !== "poll") return;
      expect(output.spec.question).toBe("Which release should ship next?");
      expect(output.spec.options.map((option) => option.value)).toEqual(["a", "b"]);
      expect(output.spec.maxSelections).toBe(1);
      expect(output.code).toContain("Select(h");
    }),
  );

  it.effect("maps prev/next buttons to pagination with an explicit default", () =>
    Effect.gen(function* () {
      const output = yield* migrateSketch({ framework: "discord.js", sketch: paginationSketch });
      expect(output.pattern).toBe("pagination");
      if (output.spec.pattern !== "pagination") return;
      expect(output.spec.pageSize).toBe(10);
      expect(output.unmapped.some((note) => note.includes("Page size"))).toBe(true);
    }),
  );

  it.effect("refuses a discord.js sketch with no supported handler shape", () =>
    Effect.gen(function* () {
      const error = yield* migrateSketch({
        framework: "discord.js",
        sketch: `client.on("messageCreate", async (message) => {
          await message.reply("hi");
        });`,
      }).pipe(Effect.flip);
      expect(error).toBeInstanceOf(SketchUnsupported);
      if (!(error instanceof SketchUnsupported)) return;
      expect(error.hints.length).toBeGreaterThan(1);
      expect(error.message).toContain("does not match");
    }),
  );

  it.effect("refuses a Bolt modal view instead of inventing fields", () =>
    Effect.gen(function* () {
      const error = yield* migrateSketch({
        framework: "bolt",
        sketch: `app.view("feedback", async ({ ack }) => {
          await ack();
        });`,
      }).pipe(Effect.flip);
      expect(error).toBeInstanceOf(SketchUnsupported);
    }),
  );

  it.effect("rejects a sketch that produces an invalid spec", () =>
    Effect.gen(function* () {
      const error = yield* migrateSketch({
        framework: "discord.js",
        sketch: sixFieldForm,
        name: "LongForm",
      }).pipe(Effect.flip);
      expect(error).toBeInstanceOf(SpecInvalid);
      if (!(error instanceof SpecInvalid)) return;
      expect(error.path).toBe("fields");
    }),
  );
});
