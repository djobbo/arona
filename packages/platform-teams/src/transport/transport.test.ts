import { Effect, Redacted } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { describe, expect, it } from "@effect/vitest";
import { FakeTeamsTransport, fakeConversationReference } from "./testing";
import { makeTeamsHttpTransport } from "./http";
import { ADAPTIVE_CARD_CONTENT_TYPE } from "../card";
import type { TeamsActivity } from "./types";

const card = {
  type: "AdaptiveCard" as const,
  version: "1.5",
  body: [{ type: "TextBlock" as const, id: "body", text: "hi", wrap: true }],
};

const activity: TeamsActivity = {
  type: "message",
  attachments: [{ contentType: ADAPTIVE_CARD_CONTENT_TYPE, content: card }],
};

describe("FakeTeamsTransport", () => {
  it.effect("assigns deterministic activity ids and records edits", () =>
    Effect.gen(function* () {
      const transport = new FakeTeamsTransport();
      const reference = fakeConversationReference();

      const first = yield* transport.sendActivity(reference, activity);
      const second = yield* transport.sendActivity(reference, activity);
      const edited = yield* transport.updateActivity(reference, first.id, activity);

      expect(first.id).toBe("activity-1");
      expect(second.id).toBe("activity-2");
      expect(edited.id).toBe("activity-1");
      expect(transport.sent).toHaveLength(2);
      expect(transport.updated).toHaveLength(1);
      expect(transport.updated[0]?.activityId).toBe("activity-1");
    }),
  );
});

describe("makeTeamsHttpTransport", () => {
  it.effect("posts and puts Bot Framework activity URLs", () =>
    Effect.gen(function* () {
      const requests: Array<{ readonly method: string; readonly url: string }> = [];
      const http = HttpClient.make((request, url) => {
        requests.push({ method: request.method, url: url.toString() });
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ id: "remote-1" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      });
      const transport = makeTeamsHttpTransport({ http, accessToken: Redacted.make("token") });
      const reference = fakeConversationReference();

      const created = yield* transport.sendActivity(reference, activity);
      const edited = yield* transport.updateActivity(reference, created.id, activity);

      expect(created.id).toBe("remote-1");
      expect(edited.id).toBe("remote-1");
      expect(requests).toEqual([
        {
          method: "POST",
          url: "https://smba.trafficmanager.net/teams/v3/conversations/conversation-1/activities",
        },
        {
          method: "PUT",
          url: "https://smba.trafficmanager.net/teams/v3/conversations/conversation-1/activities/remote-1",
        },
      ]);
    }),
  );
});
