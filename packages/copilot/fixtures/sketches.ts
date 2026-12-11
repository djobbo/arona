import type { Framework } from "../src/migrate";

/**
 * The handler sketches behind `fixtures/migrated-*.ts`.
 *
 * Each sketch is a faithful, small discord.js or Bolt handler; the migration
 * test asserts that the mapper output still equals the committed fixture, and
 * `tsconfig.json` type-checks those fixtures against
 * `@arona/platform-discord`.
 */
export interface SketchCase {
  readonly file: string;
  readonly framework: Framework;
  readonly sketch: string;
  readonly name: string;
}

const discordApproval = `client.on("interactionCreate", async (interaction) => {
  if (!interaction.isButton()) return;
  if (interaction.customId === "deploy:approve") {
    await interaction.update({ content: "Deploying build 42", components: [] });
  }
  if (interaction.customId === "deploy:deny") {
    await interaction.update({ content: "Deployment cancelled", components: [] });
  }
});`;

const discordForm = `client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "feedback") return;
  const modal = new ModalBuilder().setCustomId("feedback").setTitle("Feedback");
  const summary = new TextInputBuilder()
    .setCustomId("summary")
    .setLabel("Summary")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(120);
  const details = new TextInputBuilder()
    .setCustomId("details")
    .setLabel("Details")
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(1000);
  modal.addComponents(new ActionRowBuilder().addComponents(summary, details));
  await interaction.showModal(modal);
});`;

const boltCounter = `app.command("/counter", async ({ ack, respond }) => {
  await ack();
  await respond({ text: "Count: 0", blocks: [counterBlocks(0)] });
});

app.action("counter_increment", async ({ ack, body, respond }) => {
  await ack();
  await respond({ text: "Count: 1" });
});`;

export const sketchCases: ReadonlyArray<SketchCase> = [
  {
    file: "migrated-approval.ts",
    framework: "discord.js",
    sketch: discordApproval,
    name: "DeployApproval",
  },
  {
    file: "migrated-form.ts",
    framework: "discord.js",
    sketch: discordForm,
    name: "FeedbackForm",
  },
  {
    file: "migrated-counter.ts",
    framework: "bolt",
    sketch: boltCounter,
    name: "Counter",
  },
];
