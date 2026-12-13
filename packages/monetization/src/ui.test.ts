import { Effect, Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import { UiSchema } from "effect/ui";
import * as Discord from "@arona/platform-discord";
import { findComponent, FakeChannel } from "@arona/platform-discord/testing";
import { mountMessage as mountDiscord } from "@arona/platform-discord";
import * as Slack from "@arona/platform-slack";
import { mountMessage as mountSlack } from "@arona/platform-slack";
import { FakeSlackClient, messageRef } from "@arona/platform-slack/testing";
import { SlackWebClient } from "@arona/platform-slack";
import { feature, plan, usd } from "./schema";
import { EntitlementDenied } from "./errors";
import { comparisonLines, paywallContent, planSummaryLines } from "./ui";
import { DiscordDenialPaywall, DiscordPaywall, discordPaywallDegradations } from "./ui-discord";
import { SlackPaywall, slackPaywallDegradations } from "./ui-slack";

const free = plan({
  id: "free",
  name: "Free",
  price: usd(0),
  interval: "month",
  entitlements: [{ feature: "interaction-routing" }],
});

const pro = plan({
  id: "pro",
  name: "Pro",
  price: usd(1200),
  interval: "month",
  entitlements: [{ feature: "interaction-routing" }, { feature: "priority-support" }],
  trialDays: 7,
});

const features = [
  feature({ id: "interaction-routing", name: "Interaction routing", core: true }),
  feature({ id: "priority-support", name: "Priority support", core: false }),
];

const content = paywallContent({
  plans: [free, pro],
  features,
  requiredFeature: "priority-support",
  upgradeUrl: "https://example.test/upgrade",
  trial: { endsAt: 2_500_000, daysRemaining: 3, expired: false },
  footer: "Prices in USD.",
});

const DiscordMessage = UiSchema.TaggedEnum({ UpgradeClicked: {} });

const denial = new EntitlementDenied({
  message: "not entitled",
  subject: "user-1",
  feature: "priority-support",
  reason: "missing",
  requiredPlanId: "pro",
  paywall: content,
});

const DenialApp = Discord.component({
  name: "DenialPaywallApp",
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => DiscordDenialPaywall(h, { denial }),
});

const DiscordApp = Discord.component({
  name: "PaywallApp",
  model: Schema.Struct({}),
  message: DiscordMessage,
}).make({
  init: () => ({}),
  update: { UpgradeClicked: ($) => $.model },
  view: (h) =>
    DiscordPaywall(h, {
      content,
      onUpgrade: DiscordMessage.UpgradeClicked(),
      accentColor: "#5865f2",
    }),
});

const SlackMessage = UiSchema.TaggedEnum({ UpgradeClicked: {} });

const SlackApp = Slack.component({
  name: "PaywallSlackApp",
  model: Schema.Struct({}),
  message: SlackMessage,
}).make({
  init: () => ({}),
  update: { UpgradeClicked: ($) => $.model },
  view: (h) =>
    SlackPaywall(h, {
      content,
      onUpgrade: SlackMessage.UpgradeClicked(),
    }),
});

describe("paywall content", () => {
  it("builds a comparison and plan summaries from the catalog", () => {
    expect(planSummaryLines(content)[1]).toContain("Pro");
    expect(comparisonLines(content, "pro")).toContain("✅ Priority support");
    expect(comparisonLines(content, "free")).toContain("➖ Priority support");
    expect(content.recommendedPlanId).toBe("pro");
  });
});

describe("Discord paywall", () => {
  it.effect("renders plan gating, trial reminder, and an upgrade CTA", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DiscordApp, {});
      const payload = channel.sent[0];

      expect(findComponent(payload, (component) => component.type === 10)?.content).toBe(
        "# Upgrade to continue",
      );
      expect(
        findComponent(
          payload,
          (component) =>
            typeof component.content === "string" && component.content.includes("Priority support"),
        ),
      ).toBeDefined();
      expect(
        findComponent(
          payload,
          (component) =>
            typeof component.content === "string" &&
            component.content.includes("Your trial ends in 3 days"),
        ),
      ).toBeDefined();
      expect(findComponent(payload, (component) => component.type === 2)).toBeDefined();
      yield* root.close;
    }),
  );

  it("reports explicit limits when the catalog is too large", () => {
    const report = discordPaywallDegradations(content, { maxFeatures: 1 });
    expect(report.map((degradation) => degradation.code)).toEqual(["discord.feature-limit"]);
  });

  it.effect("renders directly from a typed denial", () =>
    Effect.gen(function* () {
      const channel = new FakeChannel();
      const { root } = yield* mountDiscord(channel.asRef(), DenialApp, {});
      expect(
        findComponent(
          channel.sent[0],
          (component) =>
            typeof component.content === "string" && component.content.includes("Priority support"),
        ),
      ).toBeDefined();
      yield* root.close;
    }),
  );
});

describe("Slack paywall", () => {
  it.effect("renders Block Kit sections, comparison text, and an upgrade action", () =>
    Effect.gen(function* () {
      const client = new FakeSlackClient();
      yield* mountSlack(messageRef(), SlackApp, {}).pipe(
        Effect.provideService(SlackWebClient, client),
      );
      const blocks = client.sent[0]?.blocks ?? [];
      const serialized = JSON.stringify(blocks);
      expect(serialized).toContain("Upgrade to continue");
      expect(serialized).toContain("Priority support");
      expect(serialized).toContain("*Priority support* is not included");
      expect(serialized).toContain("Your trial ends in 3 days");
      expect(serialized).toContain("actions");
      expect(serialized).toContain("https://example.test/upgrade");
    }),
  );

  it("reports the comparison and block limits as platform degradation", () => {
    const report = slackPaywallDegradations(content, { maxFeatures: 1 });
    const codes = report.map((degradation) => degradation.code);
    expect(codes).toContain("slack.feature-comparison-text");
    expect(codes).toContain("slack.feature-limit");
  });
});
