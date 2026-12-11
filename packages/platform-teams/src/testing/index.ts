/**
 * Test helpers for Teams integrations.
 *
 * `FakeTeamsTransport` and `fakeConversationReference` are also exported from
 * the transport subpath; this entry point keeps the application-facing imports
 * in one place.
 */
export {
  FakeTeamsTransport,
  fakeConversationReference,
  fakeInvoke,
} from "../transport/testing";
export type { TeamsSentActivity, TeamsUpdatedActivity } from "../transport/testing";
export { cardOf, actionsOf, actionIdsOf, findAction } from "./cards";
