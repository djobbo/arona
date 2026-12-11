import { type Platform, platforms } from "./limits";

/**
 * Machine-readable metadata for docs, a gallery page and a playground.
 *
 * The entry is platform-neutral: `platforms` says which concrete components
 * exist, and every entry targets both unless a capability is missing. The
 * `spec` export is the same on every platform, because the Model, message
 * schema and pure update are shared.
 */
export interface GalleryEntry {
  /** Stable id used by links and playground routes. */
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly platforms: ReadonlyArray<Platform>;
  /** Whether the component can resume from an absolute durable deadline. */
  readonly durable: boolean;
  /** The runtime-neutral module that holds the Model and transition. */
  readonly spec: string;
  /** The public export on `@arona/kit/discord`, when one exists. */
  readonly discord?: string;
  /** The public export on `@arona/kit/slack`, when one exists. */
  readonly slack?: string;
  /** A platform capability difference a reader should know about. */
  readonly note?: string;
}

const both: ReadonlyArray<Platform> = ["discord", "slack"];

/** Every component the kit ships, in reading order. */
export const gallery: ReadonlyArray<GalleryEntry> = [
  {
    id: "pagination",
    title: "Pagination",
    summary: "First, previous, next and last controls with a page indicator.",
    platforms: both,
    durable: false,
    spec: "Pagination",
    discord: "PaginationComponent",
    slack: "PaginationComponent",
  },
  {
    id: "confirm",
    title: "Confirm",
    summary: "A consequential or destructive action with an explicit cancel.",
    platforms: both,
    durable: false,
    spec: "Confirm",
    discord: "ConfirmComponent",
    slack: "ConfirmComponent",
  },
  {
    id: "poll",
    title: "Poll",
    summary: "A single-choice poll with live percentages and a close control.",
    platforms: both,
    durable: false,
    spec: "Poll",
    discord: "PollComponent",
    slack: "PollComponent",
  },
  {
    id: "approval",
    title: "Approval request",
    summary: "Approve, reject, and attach a comment to the decision.",
    platforms: both,
    durable: false,
    spec: "Approval",
    discord: "ApprovalComponent",
    slack: "ApprovalComponent",
    note: "Discord collects the comment in a modal. Slack has no text input in Arona's vocabulary; send the Commented message from a dialog instead.",
  },
  {
    id: "wizard",
    title: "Wizard",
    summary: "Multi-step choices with required-step validation, back and cancel.",
    platforms: both,
    durable: false,
    spec: "Wizard",
    discord: "WizardComponent",
    slack: "WizardComponent",
  },
  {
    id: "settings",
    title: "Settings panel",
    summary: "Select, radio and checkbox fields with save, reset and cancel.",
    platforms: both,
    durable: false,
    spec: "Settings",
    discord: "SettingsComponent",
    slack: "SettingsComponent",
    note: "Discord renders select fields as menus, radio fields as a button group and checkboxes as toggles. Slack renders all three as buttons because its vocabulary has no select.",
  },
  {
    id: "states",
    title: "State panel",
    summary: "Loading, empty, error and ready states with a retry action.",
    platforms: both,
    durable: false,
    spec: "States",
    discord: "StatePanelComponent",
    slack: "StatePanelComponent",
  },
  {
    id: "sla",
    title: "SLA countdown",
    summary: "A countdown to an absolute deadline with an optional clock tick.",
    platforms: both,
    durable: true,
    spec: "Sla",
    discord: "SlaComponent",
    slack: "SlaComponent",
    note: "Pass now from your clock. With tickEveryMs set, a Subscription sends Ticked; a durable scheduler can send Ticked instead.",
  },
  {
    id: "triage",
    title: "Ticket triage",
    summary: "Assign, escalate, resolve and reopen a support ticket.",
    platforms: both,
    durable: false,
    spec: "Triage",
    discord: "TriageComponent",
    slack: "TriageComponent",
  },
];

/** Looks up an entry by its stable id. */
export const findGalleryEntry = (id: string): GalleryEntry | undefined =>
  gallery.find((entry) => entry.id === id);

/** Every platform the gallery currently targets. */
export const galleryPlatforms = platforms;
