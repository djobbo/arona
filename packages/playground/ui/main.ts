import type {
  Control,
  ControlKind,
  LogEntry,
  Platform,
  ReplayStep,
  ScenarioSummary,
} from "../src/protocol";

/**
 * Browser UI for the playground API.
 *
 * The UI is deliberately framework-free: it owns a small amount of state, calls
 * the JSON API, and renders Discord Components V2 and Slack Block Kit payloads
 * with plain DOM. Everything it displays comes from the server, so what you see
 * is the exact wire payload the platform would receive.
 */

interface PlatformRender {
  readonly platform: Platform;
  readonly props: unknown;
  readonly payload: unknown;
  readonly controls: ReadonlyArray<Control>;
  readonly state: Readonly<Record<string, unknown>>;
}

interface RenderResult {
  readonly scenario: ScenarioSummary;
  readonly renders: ReadonlyArray<PlatformRender>;
  readonly log: ReadonlyArray<LogEntry>;
}

interface Info {
  readonly title: string;
  readonly scenarios: ReadonlyArray<ScenarioSummary>;
}

interface Problem {
  readonly code: string;
  readonly message: string;
  readonly repair?: string;
}

interface SharePayload {
  readonly scenario: string;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly steps: ReadonlyArray<ReplayStep>;
}

const platforms: ReadonlyArray<Platform> = ["discord", "slack"];

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isPlatform = (value: unknown): value is Platform => value === "discord" || value === "slack";

const isControlKind = (value: unknown): value is ControlKind =>
  value === "button" || value === "select" || value === "other";

const isArrayOf =
  <A>(guard: (value: unknown) => value is A) =>
  (value: unknown): value is ReadonlyArray<A> =>
    Array.isArray(value) && value.every(guard);

const isControl = (value: unknown): value is Control =>
  isRecord(value) &&
  typeof value.index === "number" &&
  typeof value.id === "string" &&
  typeof value.label === "string" &&
  isControlKind(value.kind) &&
  typeof value.disabled === "boolean";

const isLogEntry = (value: unknown): value is LogEntry =>
  isRecord(value) &&
  typeof value.seq === "number" &&
  isPlatform(value.platform) &&
  typeof value.index === "number" &&
  typeof value.id === "string" &&
  typeof value.label === "string" &&
  typeof value.at === "number" &&
  typeof value.changed === "boolean";

const isScenario = (value: unknown): value is ScenarioSummary =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.title === "string" &&
  (value.description === undefined || typeof value.description === "string") &&
  isArrayOf(isPlatform)(value.platforms);

const isPlatformRender = (value: unknown): value is PlatformRender =>
  isRecord(value) &&
  isPlatform(value.platform) &&
  isArrayOf(isControl)(value.controls) &&
  isRecord(value.state);

const decodeRender = (value: unknown): RenderResult => {
  if (
    !isRecord(value) ||
    !isScenario(value.scenario) ||
    !isArrayOf(isPlatformRender)(value.renders) ||
    !isArrayOf(isLogEntry)(value.log)
  ) {
    throw new Error("The playground returned an unexpected render payload");
  }
  return { scenario: value.scenario, renders: value.renders, log: value.log };
};

const decodeInfo = (value: unknown): Info => {
  if (
    !isRecord(value) ||
    typeof value.title !== "string" ||
    !isArrayOf(isScenario)(value.scenarios)
  ) {
    throw new Error("The playground returned an unexpected info payload");
  }
  return { title: value.title, scenarios: value.scenarios };
};

const problemOf = (value: unknown): Problem => {
  if (isRecord(value) && isRecord(value.error)) {
    return {
      code: typeof value.error.code === "string" ? value.error.code : "playground/unknown",
      message: typeof value.error.message === "string" ? value.error.message : "The request failed",
      ...(typeof value.error.repair === "string" ? { repair: value.error.repair } : {}),
    };
  }
  return { code: "playground/unknown", message: "The request failed" };
};

const api = (path: string, method: string, body?: unknown): Promise<unknown> =>
  fetch(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" } }),
  }).then((response) =>
    response.json().then((json) => {
      if (!response.ok) throw problemOf(json);
      return json;
    }),
  );

const el = (
  tag: string,
  attributes: {
    readonly class?: string;
    readonly text?: string;
    readonly title?: string;
    readonly type?: string;
    readonly disabled?: boolean;
    readonly onClick?: (event: MouseEvent) => void;
  } = {},
  children: ReadonlyArray<Node | string | null | undefined> = [],
): HTMLElement => {
  const element = document.createElement(tag);
  if (attributes.class !== undefined) element.className = attributes.class;
  if (attributes.text !== undefined) element.textContent = attributes.text;
  if (attributes.title !== undefined) element.title = attributes.title;
  if (attributes.type !== undefined) {
    element.setAttribute("type", attributes.type);
  }
  if (attributes.disabled === true) {
    element.setAttribute("disabled", "disabled");
  }
  if (attributes.onClick !== undefined) {
    element.addEventListener("click", attributes.onClick);
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    element.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return element;
};

const formatJson = (value: unknown): string => {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
};

const timeOf = (at: number): string =>
  new Date(at).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

const mediaUrl = (value: unknown): string | undefined => {
  if (!isRecord(value)) return undefined;
  const media = value.media;
  if (!isRecord(media)) return undefined;
  return typeof media.url === "string" ? media.url : undefined;
};

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

const controlsById = (render: PlatformRender): ReadonlyMap<string, Control> =>
  new Map(render.controls.map((control) => [control.id, control]));

/* ------------------------------------------------------------------ */
/* Root state                                                          */
/* ------------------------------------------------------------------ */

let info: Info | null = null;
let selected = "";
let result: RenderResult | null = null;
let tab: "tree" | "state" | "payload" | "log" = "state";
let visible: "both" | Platform = "both";
let payloadPlatform: Platform = "discord";
let propsPlatform: Platform = "discord";
const drafts: Record<Platform, string> = { discord: "", slack: "" };
const touched: Record<Platform, boolean> = { discord: false, slack: false };
let pending = false;

const renderOf = (platform: Platform): PlatformRender | undefined =>
  result?.renders.find((render) => render.platform === platform);

const propsByPlatform = (): Readonly<Record<string, unknown>> => {
  const props: Record<string, unknown> = {};
  for (const render of result?.renders ?? []) props[render.platform] = render.props;
  return props;
};

const syncDrafts = (): void => {
  for (const platform of platforms) {
    const render = renderOf(platform);
    if (render !== undefined && !touched[platform]) {
      drafts[platform] = formatJson(render.props);
    }
  }
};

const setStatus = (message: string, kind: "info" | "error" = "info"): void => {
  const previous = document.querySelector(".toast");
  if (previous !== null) previous.remove();
  const toast = el("div", { class: `toast ${kind}`, text: message });
  document.body.append(toast);
  window.setTimeout(
    () => {
      toast.remove();
    },
    kind === "error" ? 8000 : 4000,
  );
};

const setBusy = (busy: boolean): void => {
  pending = busy;
  document.body.dataset["busy"] = busy ? "true" : "false";
  const app = document.querySelector("#app");
  if (app !== null) app.setAttribute("aria-busy", busy ? "true" : "false");
};

const run = (promise: Promise<unknown>, after: (value: unknown) => void): void => {
  setBusy(true);
  promise
    .then((value) => {
      after(value);
    })
    .catch((problem: unknown) => {
      const message =
        isRecord(problem) && typeof problem["message"] === "string"
          ? `${problem["message"]}${typeof problem["repair"] === "string" ? ` ${problem["repair"]}` : ""}`
          : problem instanceof Error
            ? problem.message
            : String(problem);
      if (info === null) {
        const app = document.querySelector("#app");
        if (app !== null) {
          app.className = "boot";
          app.replaceChildren(el("p", { class: "boot-line", text: message }));
        }
        return;
      }
      setStatus(message, "error");
    })
    .finally(() => {
      setBusy(false);
    });
};

/* ------------------------------------------------------------------ */
/* Interactions                                                        */
/* ------------------------------------------------------------------ */

const interact = (platform: Platform, index: number): void => {
  if (result === null || pending) return;
  run(api("/api/interact", "POST", { scenario: result.scenario.id, platform, index }), (value) => {
    result = decodeRender(value);
    syncDrafts();
    mount();
  });
};

const renderScenario = (id: string, props?: Readonly<Record<string, unknown>>): void => {
  run(
    api("/api/render", "POST", { scenario: id, ...(props === undefined ? {} : { props }) }),
    (value) => {
      result = decodeRender(value);
      selected = result.scenario.id;
      touched["discord"] = false;
      touched["slack"] = false;
      syncDrafts();
      mount();
    },
  );
};

const replayCurrent = (): void => {
  if (result === null || pending) return;
  const steps = result.log.map((entry) => ({
    platform: entry.platform,
    index: entry.index,
    label: entry.label,
  }));
  run(
    api("/api/replay", "POST", {
      scenario: result.scenario.id,
      props: propsByPlatform(),
      steps,
    }),
    (value) => {
      result = decodeRender(value);
      syncDrafts();
      setStatus(`Replayed ${steps.length} interaction${steps.length === 1 ? "" : "s"}.`);
      mount();
    },
  );
};

const applyProps = (): void => {
  if (result === null || pending) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(drafts[propsPlatform]);
  } catch {
    setStatus(`The ${propsPlatform} props are not valid JSON.`, "error");
    return;
  }
  const props: Record<string, unknown> = { [propsPlatform]: parsed };
  run(api("/api/render", "POST", { scenario: result.scenario.id, props }), (value) => {
    result = decodeRender(value);
    touched[propsPlatform] = false;
    syncDrafts();
    mount();
  });
};

/* ------------------------------------------------------------------ */
/* Sharing                                                             */
/* ------------------------------------------------------------------ */

const shareLink = (): string => {
  if (result === null) return "";
  const payload: SharePayload = {
    scenario: result.scenario.id,
    props: propsByPlatform(),
    steps: result.log.map((entry) => ({
      platform: entry.platform,
      index: entry.index,
      label: entry.label,
    })),
  };
  return `${window.location.origin}${window.location.pathname}#p=${encodeURIComponent(JSON.stringify(payload))}`;
};

const share = (): void => {
  const link = shareLink();
  if (link === "") return;
  if (navigator.clipboard === undefined) {
    window.location.hash = link.slice(link.indexOf("#"));
    setStatus("Share link is in the address bar.");
    return;
  }
  void navigator.clipboard.writeText(link).then(
    () => {
      window.history.replaceState(null, "", link.slice(link.indexOf("#")));
      setStatus("Share link copied. Opening it replays this log from the start.");
    },
    () => {
      setStatus("Could not access the clipboard; the link is in the address bar.");
    },
  );
};

const parseShare = (): SharePayload | null => {
  const hash = window.location.hash;
  if (!hash.startsWith("#p=")) return null;
  try {
    const decoded: unknown = JSON.parse(decodeURIComponent(hash.slice(3)));
    if (
      !isRecord(decoded) ||
      typeof decoded["scenario"] !== "string" ||
      !Array.isArray(decoded["steps"])
    ) {
      return null;
    }
    const steps: Array<ReplayStep> = [];
    for (const step of decoded["steps"]) {
      if (!isRecord(step) || !isPlatform(step["platform"]) || typeof step["index"] !== "number") {
        return null;
      }
      steps.push({
        platform: step["platform"],
        index: step["index"],
        ...(typeof step["label"] === "string" ? { label: step["label"] } : {}),
      });
    }
    const props = isRecord(decoded["props"]) ? decoded["props"] : undefined;
    return {
      scenario: decoded["scenario"],
      ...(props === undefined ? {} : { props }),
      steps,
    };
  } catch {
    return null;
  }
};

const replayShare = (shared: SharePayload): void => {
  run(
    api("/api/replay", "POST", {
      scenario: shared.scenario,
      ...(shared.props === undefined ? {} : { props: shared.props }),
      steps: shared.steps,
    }),
    (value) => {
      result = decodeRender(value);
      selected = result.scenario.id;
      touched["discord"] = false;
      touched["slack"] = false;
      syncDrafts();
      mount();
      setStatus(`Replayed a shared session with ${shared.steps.length} interaction(s).`);
    },
  );
};

/* ------------------------------------------------------------------ */
/* Discord rendering                                                   */
/* ------------------------------------------------------------------ */

const discordChildren = (value: unknown, controls: ReadonlyMap<string, Control>): Node[] =>
  Array.isArray(value)
    ? value.map((child) => discordComponent(child, controls)).filter(isNode)
    : [];

const isNode = (value: Node | null): value is Node => value !== null;

const image = (url: string, className: string, description: string): HTMLElement => {
  const element = el("img", { class: className, title: description });
  element.setAttribute("src", url);
  return element;
};

const discordMedia = (value: unknown, className = "d-media"): Node | null => {
  const url = mediaUrl(value);
  if (url === undefined) return null;
  const description = isRecord(value) ? textOf(value["description"]) : "";
  return image(url, className, description);
};

const discordComponent = (value: unknown, controls: ReadonlyMap<string, Control>): Node | null => {
  if (!isRecord(value)) return null;
  const type = typeof value["type"] === "number" ? value["type"] : -1;
  const children = discordChildren(value["components"], controls);
  switch (type) {
    case 1:
      return el("div", { class: "d-row" }, children);
    case 17:
      return el("div", { class: "d-container" }, children);
    case 10:
      return el("div", { class: "d-text", text: textOf(value["content"]) });
    case 14:
      return el("hr", { class: "d-separator" });
    case 9: {
      const accessory = discordComponent(value["accessory"], controls);
      return el("div", { class: "d-section" }, [...children, accessory]);
    }
    case 11:
      return discordMedia(value, "d-thumb");
    case 12: {
      const items = Array.isArray(value["items"])
        ? value["items"].map((item) => discordMedia(item)).filter(isNode)
        : [];
      return el("div", { class: "d-gallery" }, items);
    }
    case 13: {
      const file = value["file"];
      if (!isRecord(file) || typeof file["url"] !== "string") return null;
      return el("div", { class: "d-file" }, [
        el("span", { text: "file" }),
        el("code", { text: file["url"] }),
      ]);
    }
    case 2: {
      const id = value["custom_id"];
      const control = typeof id === "string" ? controls.get(id) : undefined;
      const label = textOf(value["label"]);
      const style = typeof value["style"] === "number" ? value["style"] : 2;
      const classes = `d-button d-style-${style}`;
      if (control !== undefined && !control.disabled) {
        return el("button", {
          class: classes,
          type: "button",
          text: label === "" ? "button" : label,
          onClick: () => {
            interact("discord", control.index);
          },
        });
      }
      if (typeof value["url"] === "string") {
        const link = el("a", { class: classes, text: label === "" ? "link" : label });
        link.setAttribute("href", value["url"]);
        link.setAttribute("target", "_blank");
        link.setAttribute("rel", "noreferrer");
        return link;
      }
      return el("button", {
        class: `${classes} d-disabled`,
        type: "button",
        text: label === "" ? "button" : label,
        disabled: true,
      });
    }
    case 3:
    case 5:
    case 6:
    case 7:
    case 8: {
      const placeholder = textOf(value["placeholder"]);
      return el("div", { class: "d-select d-disabled" }, [
        el("span", { text: placeholder === "" ? "Select an option" : placeholder }),
        el("span", { class: "d-chevron", text: "⌄" }),
      ]);
    }
    default:
      return children.length === 0 ? null : el("div", { class: "d-container" }, children);
  }
};

const discordView = (render: PlatformRender): Node => {
  const payload = isRecord(render.payload) ? render.payload : {};
  const components = payload["components"];
  const controls = controlsById(render);
  return el(
    "div",
    { class: "d-components" },
    Array.isArray(components)
      ? components.map((component) => discordComponent(component, controls)).filter(isNode)
      : [],
  );
};

/* ------------------------------------------------------------------ */
/* Slack rendering                                                     */
/* ------------------------------------------------------------------ */

const slackText = (value: unknown, fallback: string): HTMLElement => {
  if (!isRecord(value)) return el("span", { text: fallback });
  const text = textOf(value["text"]);
  const markdown = value["type"] === "mrkdwn";
  return el("div", { class: markdown ? "s-text s-mrkdwn" : "s-text", text });
};

const slackButton = (value: unknown, controls: ReadonlyMap<string, Control>): Node | null => {
  if (!isRecord(value)) return null;
  const id = value["action_id"];
  const control = typeof id === "string" ? controls.get(id) : undefined;
  const text = isRecord(value["text"]) ? textOf(value["text"]["text"]) : "button";
  const primary = value["style"] === "primary";
  const classes = `s-button${primary ? " s-primary" : ""}`;
  if (control !== undefined && !control.disabled) {
    return el("button", {
      class: classes,
      type: "button",
      text,
      onClick: () => {
        interact("slack", control.index);
      },
    });
  }
  return el("button", {
    class: `${classes} d-disabled`,
    type: "button",
    text,
    disabled: true,
  });
};

const slackBlock = (value: unknown, controls: ReadonlyMap<string, Control>): Node | null => {
  if (!isRecord(value)) return null;
  switch (value["type"]) {
    case "section": {
      const fields = Array.isArray(value["fields"])
        ? value["fields"].map((field) => slackText(field, ""))
        : [];
      return el("div", { class: "s-section" }, [
        value["text"] === undefined ? null : slackText(value["text"], ""),
        ...(fields.length === 0 ? [] : [el("div", { class: "s-fields" }, fields)]),
      ]);
    }
    case "actions": {
      const elements = Array.isArray(value["elements"])
        ? value["elements"].map((element) => slackButton(element, controls)).filter(isNode)
        : [];
      return el("div", { class: "s-actions" }, elements);
    }
    case "divider":
      return el("hr", { class: "s-divider" });
    case "header":
      return el("h3", {
        class: "s-header",
        text: isRecord(value["text"]) ? textOf(value["text"]["text"]) : "",
      });
    case "context": {
      const elements = Array.isArray(value["elements"]) ? value["elements"] : [];
      return el(
        "div",
        { class: "s-context" },
        elements.map((element) => slackText(element, "")),
      );
    }
    case "image": {
      const url = textOf(value["image_url"]);
      if (url === "") return null;
      return image(url, "s-image", textOf(value["alt_text"]));
    }
    default:
      return el("div", { class: "s-unknown", text: `unsupported block: ${textOf(value["type"])}` });
  }
};

const slackView = (render: PlatformRender): Node => {
  const payload = isRecord(render.payload) ? render.payload : {};
  const blocks = payload["blocks"];
  const controls = controlsById(render);
  return el(
    "div",
    { class: "s-blocks" },
    Array.isArray(blocks) ? blocks.map((block) => slackBlock(block, controls)).filter(isNode) : [],
  );
};

/* ------------------------------------------------------------------ */
/* Shell                                                               */
/* ------------------------------------------------------------------ */

const header = (): HTMLElement =>
  el("header", { class: "top" }, [
    el("div", { class: "brand" }, [
      el("span", { class: "logo", text: "◈" }),
      el("div", {}, [
        el("h1", { text: "Arona playground" }),
        el("p", { text: info?.title ?? "Components on Discord and Slack" }),
      ]),
    ]),
    el("div", { class: "top-actions" }, [
      el("span", { class: "badge live", text: "no token" }),
      el("span", { class: "badge", text: "fake transports" }),
      el("div", { class: "segmented" }, [
        el("button", {
          class: visible === "both" ? "active" : "",
          type: "button",
          text: "both",
          onClick: () => {
            visible = "both";
            mount();
          },
        }),
        ...platforms.map((platform) =>
          el("button", {
            class: visible === platform ? "active" : "",
            type: "button",
            text: platform,
            disabled: !(result?.renders.some((render) => render.platform === platform) ?? false),
            onClick: () => {
              visible = platform;
              mount();
            },
          }),
        ),
      ]),
      el("button", {
        class: "ghost",
        type: "button",
        text: "Replay log",
        disabled: result === null || result.log.length === 0,
        onClick: replayCurrent,
      }),
      el("button", {
        class: "primary",
        type: "button",
        text: "Share",
        disabled: result === null,
        onClick: share,
      }),
    ]),
  ]);

const scenarioList = (): HTMLElement =>
  el("section", { class: "rail-section" }, [
    el("h2", { text: "Scenarios" }),
    el(
      "div",
      { class: "scenario-list" },
      (info?.scenarios ?? []).map((scenario) =>
        el(
          "button",
          {
            class: `scenario${scenario.id === selected ? " active" : ""}`,
            type: "button",
            onClick: () => {
              if (pending) return;
              touched["discord"] = false;
              touched["slack"] = false;
              selected = scenario.id;
              renderScenario(scenario.id);
            },
          },
          [
            el("span", { class: "scenario-title", text: scenario.title }),
            el("span", { class: "scenario-meta", text: scenario.platforms.join(" + ") }),
          ],
        ),
      ),
    ),
  ]);

const propsEditor = (): HTMLElement => {
  const available = result?.renders.map((render) => render.platform) ?? [];
  const chosen = available.includes(propsPlatform) ? propsPlatform : (available[0] ?? "discord");
  propsPlatform = chosen;
  return el("section", { class: "rail-section" }, [
    el("h2", { text: "Props" }),
    el(
      "div",
      { class: "tabs small" },
      platforms.map((platform) =>
        el("button", {
          class: `tab${platform === chosen ? " active" : ""}`,
          type: "button",
          text: platform,
          disabled: !available.includes(platform),
          onClick: () => {
            propsPlatform = platform;
            mount();
          },
        }),
      ),
    ),
    el("textarea", {
      class: "props",
      text: drafts[chosen],
    }),
    el("div", { class: "row" }, [
      el("button", {
        class: "primary",
        type: "button",
        text: "Apply props",
        disabled: result === null,
        onClick: applyProps,
      }),
      el("button", {
        class: "ghost",
        type: "button",
        text: "Reset",
        disabled: result === null,
        onClick: () => {
          touched[chosen] = false;
          syncDrafts();
          mount();
        },
      }),
    ]),
    el("p", {
      class: "hint",
      text: "Props are validated against the component's props schema. Applying them remounts the scenario.",
    }),
  ]);
};

const textarea = (): HTMLTextAreaElement | null => document.querySelector("textarea.props");

const rail = (): HTMLElement =>
  el("aside", { class: "rail" }, [
    scenarioList(),
    propsEditor(),
    el("section", { class: "rail-section grow" }, [
      el("h2", { text: "How it works" }),
      el("p", {
        class: "hint",
        text: "Each panel is a live Effect UI mount against the platform's fake transport. Buttons dispatch the same interaction payload the platform would send.",
      }),
      el("p", {
        class: "hint",
        text: "Edit props, click controls, inspect state, then share the URL to replay the log.",
      }),
    ]),
  ]);

const chat = (render: PlatformRender): HTMLElement =>
  el("div", { class: `chat ${render.platform}` }, [
    el("div", { class: "channel" }, [
      el("span", { class: "hash", text: "#" }),
      el("span", { text: "playground" }),
      el("span", {
        class: "channel-note",
        text: render.platform === "discord" ? "guild" : "workspace",
      }),
    ]),
    el("div", { class: "message" }, [
      el("div", { class: "avatar", text: render.platform === "discord" ? "A" : "a" }),
      el("div", { class: "message-body" }, [
        el("div", { class: "message-meta" }, [
          el("span", { class: "author", text: "arona" }),
          el("span", { class: "app-tag", text: "APP" }),
          el("span", { class: "time", text: timeOf(Date.now()) }),
        ]),
        render.platform === "discord" ? discordView(render) : slackView(render),
      ]),
    ]),
  ]);

const controlStrip = (render: PlatformRender): HTMLElement =>
  el("div", { class: "controls" }, [
    el("span", { class: "controls-label", text: "controls" }),
    ...(render.controls.length === 0
      ? [el("span", { class: "hint", text: "none yet" })]
      : render.controls.map((control) =>
          el("button", {
            class: `chip${control.kind === "button" ? "" : " inert"}${control.disabled ? " disabled" : ""}`,
            type: "button",
            text: `[${control.index}] ${control.kind === "button" ? control.label : `${control.label} · ${control.kind}`}`,
            disabled: control.kind !== "button" || control.disabled,
            onClick: () => {
              interact(render.platform, control.index);
            },
          }),
        )),
  ]);

const panel = (render: PlatformRender): HTMLElement =>
  el("section", { class: `panel ${render.platform}` }, [
    el("header", { class: "panel-head" }, [
      el("span", { class: "dot" }),
      el("span", { class: "panel-name", text: render.platform }),
      el("span", { class: "panel-note", text: "fake transport" }),
      el("span", {
        class: "panel-meta",
        text: `${Object.keys(render.state).filter((path) => !path.startsWith("~")).length} models`,
      }),
    ]),
    chat(render),
    controlStrip(render),
  ]);

const stage = (): HTMLElement => {
  if (result === null) {
    return el("main", { class: "stage empty" }, [
      el("div", { class: "empty-card" }, [
        el("h2", { text: "Pick a scenario" }),
        el("p", {
          text: "Components mount against Discord and Slack fakes, so nothing leaves this machine.",
        }),
      ]),
    ]);
  }
  const filtered = result.renders.filter(
    (render) => visible === "both" || render.platform === visible,
  );
  const shown = filtered.length === 0 ? result.renders : filtered;
  return el("main", { class: `stage ${shown.length === 1 ? "one" : ""}` }, shown.map(panel));
};

interface TreeNode {
  readonly name: string;
  readonly children: Map<string, TreeNode>;
}

const treeOf = (state: Readonly<Record<string, unknown>>): HTMLElement => {
  const root: TreeNode = { name: "", children: new Map() };
  for (const path of Object.keys(state)) {
    if (path.startsWith("~")) continue;
    let node = root;
    for (const segment of path.split("/").filter((part) => part !== "")) {
      let child = node.children.get(segment);
      if (child === undefined) {
        child = { name: segment, children: new Map() };
        node.children.set(segment, child);
      }
      node = child;
    }
  }
  const list = (node: TreeNode): HTMLElement =>
    el(
      "ul",
      { class: "tree" },
      [...node.children.values()].map((child) =>
        el("li", {}, [
          el("span", { class: "tree-name", text: child.name }),
          child.children.size === 0 ? null : list(child),
        ]),
      ),
    );
  return root.children.size === 0
    ? el("p", { class: "hint", text: "No mounted component paths." })
    : list(root);
};

const inspectorContent = (): HTMLElement => {
  if (result === null) return el("p", { class: "hint", text: "Render a scenario to inspect it." });
  if (tab === "tree") {
    return el(
      "div",
      { class: "inspector-body" },
      result.renders.map((render) =>
        el("section", { class: "inspector-section" }, [
          el("h3", {}, [el("span", { class: `dot ${render.platform}` }), render.platform]),
          treeOf(render.state),
        ]),
      ),
    );
  }
  if (tab === "state") {
    return el(
      "div",
      { class: "inspector-body" },
      result.renders.map((render) =>
        el("section", { class: "inspector-section" }, [
          el("h3", {}, [el("span", { class: `dot ${render.platform}` }), render.platform]),
          el("h4", { text: "state" }),
          el("pre", { text: formatJson(render.state) }),
          el("h4", { text: "props" }),
          el("pre", { text: formatJson(render.props) }),
        ]),
      ),
    );
  }
  if (tab === "payload") {
    const chosen = result.renders.some((render) => render.platform === payloadPlatform)
      ? payloadPlatform
      : (result.renders[0]?.platform ?? "discord");
    const render = renderOf(chosen);
    return el("div", { class: "inspector-body" }, [
      el(
        "div",
        { class: "tabs small" },
        result.renders.map((candidate) =>
          el("button", {
            class: `tab${candidate.platform === chosen ? " active" : ""}`,
            type: "button",
            text: candidate.platform,
            onClick: () => {
              payloadPlatform = candidate.platform;
              mount();
            },
          }),
        ),
      ),
      el("pre", { class: "payload", text: formatJson(render?.payload) }),
    ]);
  }
  return el("div", { class: "inspector-body" }, [
    result.log.length === 0
      ? el("p", { class: "hint", text: "Click a control in either panel to start a log." })
      : el(
          "ol",
          { class: "log" },
          result.log.map((entry) =>
            el("li", { class: entry.changed ? "log-entry changed" : "log-entry" }, [
              el("span", { class: "log-seq", text: `#${entry.seq}` }),
              el("span", { class: `log-platform ${entry.platform}`, text: entry.platform }),
              el("span", { class: "log-control", text: `[${entry.index}] ${entry.label}` }),
              el("span", { class: "log-time", text: timeOf(entry.at) }),
            ]),
          ),
        ),
    el("p", {
      class: "hint",
      text: "Replay re-mounts from the first control and applies each step in order. Share copies a URL with this log.",
    }),
  ]);
};

const inspector = (): HTMLElement =>
  el("aside", { class: "inspector" }, [
    el(
      "div",
      { class: "tabs" },
      (["tree", "state", "payload", "log"] as const).map((name) =>
        el("button", {
          class: `tab${tab === name ? " active" : ""}`,
          type: "button",
          text: name,
          onClick: () => {
            tab = name;
            mount();
          },
        }),
      ),
    ),
    inspectorContent(),
  ]);

const mount = (): void => {
  if (info === null) return;
  const app = document.querySelector("#app");
  if (app === null) return;
  app.className = "app";
  app.replaceChildren(header(), rail(), stage(), inspector());

  const area = textarea();
  if (area !== null) {
    area.value = drafts[propsPlatform];
    area.addEventListener("input", () => {
      drafts[propsPlatform] = area.value;
      touched[propsPlatform] = true;
    });
  }
};

const load = (): void => {
  run(api("/api/info", "GET"), (value) => {
    info = decodeInfo(value);
    const shared = parseShare();
    if (shared !== null) {
      selected = shared.scenario;
      replayShare(shared);
      return;
    }
    const first = info.scenarios[0];
    if (first === undefined) {
      setStatus("The entry module defines no scenarios.", "error");
      return;
    }
    selected = first.id;
    renderScenario(first.id);
  });
};

load();
