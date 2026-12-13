import type { ComponentSpec } from "../src/spec";

/**
 * The specs behind every committed fixture.
 *
 * `fixtures/*.ts` are the exact mapper output for these specs; the snapshot
 * test regenerates them and compares. The fixture files are included in
 * `tsconfig.json`, so they are also type-checked against
 * `@arona/platform-discord`.
 */
export interface FixtureSpec {
  readonly file: string;
  readonly spec: ComponentSpec;
}

export const fixtureSpecs: ReadonlyArray<FixtureSpec> = [
  {
    file: "counter.ts",
    spec: {
      pattern: "counter",
      name: "Counter",
      description: "Counts up and down.",
      label: "Counter",
      initial: 0,
      step: 1,
      command: { name: "counter", description: "Counting example command" },
    },
  },
  {
    file: "poll.ts",
    spec: {
      pattern: "poll",
      name: "Poll",
      description: "Pick one option.",
      question: "Which release should ship next?",
      options: [
        { value: "a", label: "Release A" },
        { value: "b", label: "Release B" },
        { value: "c", label: "Release C" },
      ],
      maxSelections: 1,
    },
  },
  {
    file: "approval.ts",
    spec: {
      pattern: "approval",
      name: "ApprovalCard",
      description: "Deployments wait for one reviewer.",
      request: "Deploy build 42 to production?",
      approveLabel: "Deploy",
      denyLabel: "Cancel",
    },
  },
  {
    file: "pagination.ts",
    spec: {
      pattern: "pagination",
      name: "Pagination",
      description: "Browse characters.",
      pageSize: 10,
      totalItems: 47,
      itemLabel: "character",
    },
  },
  {
    file: "form.ts",
    spec: {
      pattern: "form",
      name: "FeedbackForm",
      title: "Feedback",
      description: "Tell us how the release went.",
      submitLabel: "Send feedback",
      fields: [
        {
          kind: "text",
          name: "summary",
          label: "Summary",
          placeholder: "One line",
          required: true,
          maxLength: 120,
        },
        {
          kind: "paragraph",
          name: "details",
          label: "Details",
          placeholder: "What happened?",
          maxLength: 1_000,
        },
        { kind: "checkbox", name: "follow_up", label: "Contact me", defaultChecked: true },
        {
          kind: "select",
          name: "rating",
          label: "Rating",
          required: true,
          options: [
            { value: "good", label: "Good" },
            { value: "ok", label: "OK" },
            { value: "bad", label: "Bad" },
          ],
        },
      ],
    },
  },
  {
    file: "settings.ts",
    spec: {
      pattern: "settings",
      name: "Settings",
      title: "Notification settings",
      toggles: [
        { key: "notifications", label: "Notifications", default: true },
        {
          key: "weekly_digest",
          label: "Weekly digest",
          description: "A Monday summary in the announcements channel.",
          default: false,
        },
      ],
    },
  },
];
