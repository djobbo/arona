import type { BotNode } from "@arona/core";
import fc from "fast-check";
import { describe, expect, it } from "@effect/vitest";
import { ACTION_FUNCTION, ACTION_ID_PARAMETER } from "../constants";
import { GoogleChatHost } from "../host";
import type { GoogleChatMessagePayload, GoogleChatWidget } from "../schema";
import { actionIdOfButton, firstButton } from "../testing";

const buttonsOf = (payload: GoogleChatMessagePayload) =>
  payload.cardsV2.flatMap((card) =>
    card.card.sections.flatMap((section) =>
      section.widgets.flatMap((widget: GoogleChatWidget) =>
        "buttonList" in widget ? widget.buttonList.buttons : [],
      ),
    ),
  );

const addButton = (host: GoogleChatHost, index: number, actionId?: string): BotNode => {
  const button = host.createElement("button");
  host.insertBefore(button, host.createText(`B${index}`), undefined);
  if (actionId !== undefined) host.setAttr(button, "customId", actionId);
  host.setEvents(button, { click: "clicked" }, () => true, {});
  host.insertBefore(host.container, button, undefined);
  return button;
};

describe("Google Chat action id stability", () => {
  it("keeps explicit ids and host-generated ids stable across snapshots", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 100_000 }), { maxLength: 8 }), (values) => {
        const host = new GoogleChatHost({ prefix: "stable" });
        const explicit = values.map((value, index) => `action-${value}-${index}`);
        const nodes = values.map((_, index) =>
          addButton(host, index, index % 2 === 0 ? explicit[index] : undefined),
        );

        host.commit();
        const first = host.snapshot();
        const second = host.snapshot();
        expect(JSON.stringify(first)).toBe(JSON.stringify(second));

        const rendered = buttonsOf(first);
        expect(rendered).toHaveLength(values.length);

        for (let index = 0; index < rendered.length; index += 1) {
          const node = nodes[index];
          if (node === undefined) throw new Error("missing button node");
          const actionId = actionIdOfButton(rendered[index]);
          expect(actionId).toBeTruthy();
          if (index % 2 === 0) {
            expect(actionId).toBe(explicit[index]);
          } else {
            expect(actionId).toBe(node.customId ?? node.id);
          }
          expect(host.handles(actionId ?? "")).toBe(true);

          const onClick = rendered[index]?.onClick;
          expect(onClick).toBeDefined();
          if (onClick !== undefined && "action" in onClick) {
            expect(onClick.action.function).toBe(ACTION_FUNCTION);
            expect(onClick.action.parameters?.[0]?.key).toBe(ACTION_ID_PARAMETER);
            expect(onClick.action.parameters?.[0]?.value).toBe(actionId);
          }
        }

        host.commit();
        expect(host.snapshot()).toEqual(first);
        expect(actionIdOfButton(firstButton(first))).toBe(actionIdOfButton(firstButton(second)));
      }),
      { numRuns: 200, endOnFailure: true },
    );
  });
});
