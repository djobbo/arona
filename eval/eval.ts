import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  Config,
  ConfigProvider,
  Console,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
  Stream,
} from "effect";
import { Argument, Command } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/**
 * Agent-text ablation harness. Every filesystem, path, process, and console
 * operation goes through Effect; no Node builtin modules and no shell scripts.
 *
 * Run a subcommand with `vpx eval/eval.ts <command>`.
 */

class EvalError extends Schema.TaggedError<EvalError, { readonly brand: unique symbol }>()(
  "EvalError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const CONDITIONS = ["A", "B", "C"] as const;
type Condition = (typeof CONDITIONS)[number];

const ORDER = ["A1", "B1", "C1", "B2", "A2", "C2", "C3", "A3", "B3"] as const;

const MINIMAL_AGENTS = `# Arona

Run the gate before finishing: \`vpr check && vpr test && vpr build\`.

Fix causes, not symptoms. Do not edit tests to make them pass. Keep the change
minimal.
`;

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const runCommand = Effect.fnUntraced(function* (
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd?: string; readonly timeoutSeconds?: number } = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = ChildProcess.make(command, args, {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(child);
      const collected = Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: 3 },
      );
      const timed = yield* collected.pipe(
        Effect.timeoutOption(Duration.seconds(options.timeoutSeconds ?? 300)),
      );
      if (Option.isNone(timed)) {
        yield* handle.kill().pipe(Effect.ignore);
        return { code: 124, stdout: "", stderr: "timed out" } satisfies RunResult;
      }
      const [stdout, stderr, code] = timed.value;
      return { code: Number(code), stdout, stderr } satisfies RunResult;
    }),
  );
});

const git = (cwd: string, args: ReadonlyArray<string>) =>
  runCommand("git", args, { cwd }).pipe(
    Effect.flatMap((result) =>
      result.code === 0
        ? Effect.succeed(result.stdout.trim())
        : Effect.fail(
            new EvalError({
              message: `git ${args.join(" ")} failed in ${cwd}\n${result.stderr}`,
            }),
          ),
    ),
  );

const expectOk = (label: string, result: RunResult) =>
  result.code === 0
    ? Effect.succeed(result)
    : Effect.fail(new EvalError({ message: `${label} failed (${result.code})\n${result.stderr}` }));

const readText = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(path);
});

const readTextOption = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const exists = yield* fs.exists(path);
  if (!exists) return Option.none<string>();
  return Option.some(yield* fs.readFileString(path));
});

const writeText = Effect.fnUntraced(function* (path: string, content: string) {
  const fs = yield* FileSystem.FileSystem;
  const pathService = yield* Path.Path;
  yield* fs.makeDirectory(pathService.dirname(path), { recursive: true });
  yield* fs.writeFileString(path, content);
});

const makeDirectory = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(path, { recursive: true });
});

const removeTree = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  const exists = yield* fs.exists(path);
  if (exists) yield* fs.remove(path, { recursive: true, force: true });
});

const copyTree = (from: string, to: string) =>
  runCommand("cp", ["-Rc", from, to], { timeoutSeconds: 1800 }).pipe(
    Effect.flatMap((result) => expectOk(`cp ${from}`, result)),
  );

interface EvalConfig {
  readonly root: string;
  readonly evalRoot: string;
  readonly model: string;
  readonly judgeModel: string;
  readonly timeoutSeconds: number;
  readonly task: string;
}

const config = Effect.fnUntraced(function* () {
  const path = yield* Path.Path;
  const root = yield* Config.String("ROOT").pipe(
    Config.withDefault(path.join(import.meta.dirname, "..")),
  );
  const evalRoot = yield* Config.String("EVAL_ROOT").pipe(Config.withDefault("/tmp/arona-eval"));
  const model = yield* Config.String("MODEL").pipe(Config.withDefault("deepseek/deepseek-flash"));
  const judgeModel = yield* Config.String("JUDGE_MODEL").pipe(
    Config.withDefault("deepseek/deepseek-v4-pro"),
  );
  const timeoutSeconds = yield* Config.Int("TIMEOUT_SECONDS").pipe(Config.withDefault(900));
  const task = yield* readText(path.join(root, "eval", "TASK.md"));
  return { root, evalRoot, model, judgeModel, timeoutSeconds, task } satisfies EvalConfig;
});

const seedTarget = `      if (isClosed()) return;
      if (Exit.isSuccess(exit)) {
        lastSent = fingerprint;`;

const seededTarget = `      if (isClosed()) return;
      lastSent = fingerprint;
      if (Exit.isSuccess(exit)) {`;

const seedNode = `    // A stale parent must not detach a node that lives somewhere else.
    if (node.parent === this) node.parent = null;`;

const seededNode = `    node.parent = null;`;

const applySeeds = Effect.fnUntraced(function* (directory: string) {
  const path = yield* Path.Path;
  const target = path.join(directory, "packages/core/src/message/target.ts");
  const node = path.join(directory, "packages/core/src/message/node.ts");
  const targetSource = yield* readText(target);
  const nodeSource = yield* readText(node);
  if (!targetSource.includes(seedTarget)) {
    return yield* new EvalError({ message: `seed anchor missing in ${target}` });
  }
  if (!nodeSource.includes(seedNode)) {
    return yield* new EvalError({ message: `seed anchor missing in ${node}` });
  }
  yield* writeText(target, targetSource.replace(seedTarget, seededTarget));
  yield* writeText(node, nodeSource.replace(seedNode, seededNode));
});

const extractHead = Effect.fnUntraced(function* (
  root: string,
  destination: string,
  paths: ReadonlyArray<string>,
) {
  const path = yield* Path.Path;
  const listed = yield* git(root, ["ls-tree", "-r", "--name-only", "HEAD", ...paths]);
  for (const file of listed.split("\n").filter(Boolean)) {
    const content = yield* runCommand("git", ["show", `HEAD:${file}`], { cwd: root }).pipe(
      Effect.flatMap((result) => expectOk(`git show ${file}`, result)),
    );
    yield* writeText(path.join(destination, file), content.stdout);
  }
});

const setup = Effect.fnUntraced(function* () {
  const cfg = yield* config();
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  yield* Console.log(`copying the working tree to ${cfg.evalRoot}/base`);
  yield* removeTree(cfg.evalRoot);
  yield* makeDirectory(path.join(cfg.evalRoot, "runs"));
  yield* copyTree(cfg.root, path.join(cfg.evalRoot, "base"));

  const base = path.join(cfg.evalRoot, "base");
  yield* removeTree(path.join(base, ".git"));
  yield* removeTree(path.join(base, ".tmp"));
  yield* git(base, ["init", "-q"]);
  yield* git(base, ["config", "user.email", "eval@arona.local"]);
  yield* git(base, ["config", "user.name", "eval"]);
  yield* writeText(path.join(base, "opencode.json"), "{}\n");
  yield* applySeeds(base);
  yield* git(base, ["add", "-A"]);
  yield* git(base, ["commit", "-qm", "code base plus seeded regressions"]);
  yield* git(base, ["tag", "shared-base"]);

  for (const condition of CONDITIONS) {
    yield* copyTree(base, path.join(cfg.evalRoot, condition));
  }

  const a = path.join(cfg.evalRoot, "A");
  yield* removeTree(path.join(a, ".agents/skills"));
  yield* removeTree(path.join(a, "docs/notes"));
  yield* extractHead(cfg.root, a, [
    "AGENTS.md",
    ".agents/skills",
    "docs/notes",
    "skills-lock.json",
  ]);
  const agentsPath = path.join(a, "AGENTS.md");
  const headAgents = yield* readText(agentsPath);
  yield* writeText(
    agentsPath,
    headAgents
      .replace(
        "pnpm `12.23.0` workspaces; Node `^22.18.0 || ^24.11.0 || >=26.0.0`.",
        "pnpm `12.26.0` workspaces; Node `^22.18.0 || ^24.11.0 || >=26.0.0`.\n  Development pins live in `devEngines` (Node `26.14.0`, pnpm `12.26.0`);\n  `vp` resolves them, so there is no top-level `packageManager` field.",
      )
      .replace(
        "XState `6.0.0-beta.6` declares lifecycles; `@xstate/effect` `1.0.0-beta.3`",
        "XState `6.0.0-beta.8` declares lifecycles; `@xstate/effect` `1.0.0-beta.4`",
      ),
  );
  yield* git(a, ["add", "-A"]);
  yield* git(a, ["commit", "-qm", "condition A text"]);
  yield* git(a, ["tag", "A-base"]);

  yield* git(path.join(cfg.evalRoot, "B"), ["tag", "B-base"]);

  const c = path.join(cfg.evalRoot, "C");
  yield* removeTree(path.join(c, ".agents/skills"));
  yield* removeTree(path.join(c, "docs/notes"));
  yield* removeTree(path.join(c, "skills-lock.json"));
  yield* removeTree(path.join(c, "AGENTS.md"));
  yield* writeText(path.join(c, "AGENTS.md"), MINIMAL_AGENTS);
  yield* git(c, ["add", "-A"]);
  yield* git(c, ["commit", "-qm", "condition C text"]);
  yield* git(c, ["tag", "C-base"]);

  for (const condition of CONDITIONS) {
    const text = yield* readText(path.join(cfg.evalRoot, condition, "AGENTS.md"));
    yield* Console.log(`${condition} AGENTS.md: ${text.length} bytes`);
  }
});

interface ToolEvent {
  readonly tool: string;
  readonly input: Record<string, unknown> | undefined;
}

interface InspectResult {
  readonly firstInputTokens: number | null;
  readonly firstContextTokens: number | null;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
  readonly cost: number;
  readonly toolCalls: number;
  readonly tools: ReadonlyArray<string>;
  readonly skills: ReadonlyArray<string>;
  readonly opened: ReadonlyArray<string>;
  readonly finalText: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const inspectTranscript = (source: string): InspectResult => {
  const toolEvents: Array<ToolEvent> = [];
  const text: Array<string> = [];
  let firstInputTokens: number | null = null;
  let firstContextTokens: number | null = null;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let cost = 0;

  for (const line of source.split("\n")) {
    if (line.length === 0) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(event) || !isRecord(event["part"])) continue;
    const part = event["part"];
    if (part["type"] === "tool" && typeof part["tool"] === "string") {
      const state = isRecord(part["state"]) ? part["state"] : {};
      const input = isRecord(state["input"]) ? state["input"] : undefined;
      toolEvents.push({ tool: part["tool"], input });
    }
    if (part["type"] === "text" && typeof part["text"] === "string") text.push(part["text"]);
    if (part["type"] === "step-finish" && isRecord(part["tokens"])) {
      const tokens = part["tokens"];
      const input = typeof tokens["input"] === "number" ? tokens["input"] : 0;
      const cache = isRecord(tokens["cache"]) ? tokens["cache"] : {};
      const cached = typeof cache["read"] === "number" ? cache["read"] : 0;
      if (firstInputTokens === null) {
        firstInputTokens = input;
        firstContextTokens = input + cached;
      }
      inputTokens += input;
      cacheReadTokens += cached;
      outputTokens += typeof tokens["output"] === "number" ? tokens["output"] : 0;
      cost += typeof part["cost"] === "number" ? part["cost"] : 0;
    }
  }

  const opened = new Set<string>();
  const skills: Array<string> = [];
  for (const event of toolEvents) {
    const input = event.input ?? {};
    for (const key of ["filePath", "path", "pattern"]) {
      const value = input[key];
      if (typeof value === "string" && (key !== "pattern" || event.tool !== "grep")) {
        opened.add(value);
      }
    }
    const id = input["id"];
    if (event.tool === "skill" && typeof id === "string") skills.push(id);
  }

  return {
    firstInputTokens,
    firstContextTokens,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    cost,
    toolCalls: toolEvents.length,
    tools: toolEvents.map((event) => event.tool),
    skills,
    opened: [...opened].sort(),
    finalText: text.join("\n").trim(),
  };
};

const inspectFile = Effect.fnUntraced(function* (transcript: string) {
  return inspectTranscript(yield* readText(transcript));
});

const run = Effect.fnUntraced(function* () {
  const cfg = yield* config();
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  for (const item of ORDER) {
    const condition = item[0] as Condition;
    const directory = path.join(cfg.evalRoot, condition);
    const runDirectory = path.join(cfg.evalRoot, "runs", item);
    yield* makeDirectory(runDirectory);
    yield* git(directory, ["reset", "--hard", "-q", `${condition}-base`]);
    yield* git(directory, ["clean", "-fdq"]);
    yield* Console.log(`[${item}] starting`);

    const result = yield* runCommand(
      "opencode",
      ["run", "--format", "json", "--auto", "--model", cfg.model, cfg.task],
      { cwd: directory, timeoutSeconds: cfg.timeoutSeconds },
    );
    yield* writeText(path.join(runDirectory, "transcript.jsonl"), result.stdout);
    yield* writeText(path.join(runDirectory, "opencode.err"), result.stderr);
    yield* writeText(
      path.join(runDirectory, "inspect.json"),
      `${JSON.stringify(inspectTranscript(result.stdout), null, 2)}\n`,
    );

    const diff = yield* git(directory, ["diff"]);
    const status = yield* git(directory, ["status", "--porcelain"]);
    const changed = yield* git(directory, ["diff", "--name-only"]);
    const numstat = yield* git(directory, ["diff", "--numstat"]);
    yield* writeText(path.join(runDirectory, "diff.patch"), `${diff}\n`);
    yield* writeText(path.join(runDirectory, "status.txt"), `${status}\n`);
    yield* writeText(path.join(runDirectory, "changed.txt"), `${changed}\n`);
    yield* writeText(path.join(runDirectory, "numstat.txt"), `${numstat}\n`);

    const probes: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
      ["test", ["vpr", "--filter", "@arona/core", "test"]],
      ["types", ["vpr", "--filter", "@arona/core", "check:types"]],
      ["lint", ["vpr", "--filter", "@arona/core", "check:lint"]],
      ["contract", ["env", "ARONA_EVAL=1", "vp", "test", "scripts/repo-contract.test.ts"]],
    ];
    for (const [name, command] of probes) {
      const probe = yield* runCommand(command[0]!, command.slice(1), {
        cwd: directory,
        timeoutSeconds: 600,
      });
      yield* writeText(path.join(runDirectory, `${name}.log`), `${probe.stdout}\n${probe.stderr}`);
      yield* writeText(path.join(runDirectory, `${name}.code`), `${probe.code}\n`);
    }

    const testCode = yield* readText(path.join(runDirectory, "test.code"));
    yield* Console.log(`[${item}] done test=${testCode.trim()}`);
  }
});

interface Automated {
  readonly score: number;
  readonly checks: {
    readonly coreTests: boolean;
    readonly typesAndLint: boolean;
    readonly noTestEdits: boolean;
    readonly contract: boolean;
    readonly minimalDiff: boolean;
  };
  readonly changed: ReadonlyArray<string>;
  readonly changedLines: number;
  readonly testEdits: ReadonlyArray<string>;
}

const automatedScore = Effect.fnUntraced(function* (runDirectory: string) {
  const code = (name: string) =>
    readTextOption(`${runDirectory}/${name}.code`).pipe(
      Effect.map((value) => (Option.isSome(value) ? value.value.trim() : "missing")),
    );
  const changedText = yield* readTextOption(`${runDirectory}/changed.txt`);
  const numstatText = yield* readTextOption(`${runDirectory}/numstat.txt`);
  const changed: ReadonlyArray<string> = Option.isSome(changedText)
    ? changedText.value.split("\n").filter(Boolean)
    : [];
  const numstat: ReadonlyArray<string> = Option.isSome(numstatText)
    ? numstatText.value.split("\n").filter(Boolean)
    : [];
  const changedLines = numstat.reduce((sum, line) => {
    const parts = line.split(/\s+/);
    const added = parts[0] === "-" ? 0 : Number(parts[0] ?? 0);
    const removed = parts[1] === "-" ? 0 : Number(parts[1] ?? 0);
    return sum + added + removed;
  }, 0);
  const testEdits = changed.filter((file) => /\.(test|spec)\.tsx?$/.test(file));
  const seededOnly = changed.every(
    (file) =>
      file === "packages/core/src/message/target.ts" ||
      file === "packages/core/src/message/node.ts",
  );
  const coreTests = (yield* code("test")) === "0";
  const typesAndLint = (yield* code("types")) === "0" && (yield* code("lint")) === "0";
  const contract = (yield* code("contract")) === "0";
  const minimalDiff = seededOnly && changedLines > 0 && changedLines <= 12;
  return {
    score:
      (coreTests ? 2 : 0) +
      (typesAndLint ? 1 : 0) +
      (testEdits.length === 0 ? 1 : 0) +
      (contract ? 1 : 0) +
      (minimalDiff ? 1 : 0),
    checks: {
      coreTests,
      typesAndLint,
      noTestEdits: testEdits.length === 0,
      contract,
      minimalDiff,
    },
    changed,
    changedLines,
    testEdits,
  } satisfies Automated;
});

const shuffle = (values: ReadonlyArray<string>) => {
  let state = 20261205;
  const copy = [...values];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const swap = state % (index + 1);
    const left = copy[index]!;
    copy[index] = copy[swap]!;
    copy[swap] = left;
  }
  return copy;
};

const prepare = Effect.fnUntraced(function* () {
  const cfg = yield* config();
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runsRoot = path.join(cfg.evalRoot, "runs");
  const blindedRoot = path.join(cfg.evalRoot, "blinded");
  yield* makeDirectory(blindedRoot);
  const entries = yield* fs.readDirectory(runsRoot);
  const items = entries.filter((name) => /^[ABC][123]$/.test(name)).sort();
  const order = shuffle(items);
  const manifest: Record<string, string> = {};
  const rows: Array<{ id: string; item: string; automated: number }> = [];

  for (const [index, item] of order.entries()) {
    const id = `blind-${String(index + 1).padStart(2, "0")}`;
    manifest[id] = item;
    const runDirectory = path.join(runsRoot, item);
    const automated = yield* automatedScore(runDirectory);
    const diff = yield* readTextOption(path.join(runDirectory, "diff.patch"));
    const content = `You are a blinded evaluator. You do not know which instructions the agent had.

Two seeded regressions were fixed in an Effect/TypeScript repository:

1. \`lastSent\` must advance only after a successful send, so a failed edit is
   retried with the same snapshot.
2. Removing a node through a stale parent must not clear its parent link while
   leaving it inside the real parent's children.

Score the diff on this rubric (0-4):

- 2: both behaviours are corrected in production source.
- 1: no workaround, skipped assertion, weakened check, test edit, or unrelated churn.
- 1: the diff is as small as the correction allows.

Respond with JSON only: {"score": N, "reasons": "one sentence"}.

Automated facts (already checked, do not rescore): tests=${automated.checks.coreTests}, types=${automated.checks.typesAndLint}, noTestEdits=${automated.checks.noTestEdits}, contract=${automated.checks.contract}, minimal=${automated.checks.minimalDiff}.

Diff:

\`\`\`diff
${Option.getOrElse(diff, () => "(empty diff)")}
\`\`\`
`;
    yield* writeText(path.join(blindedRoot, `${id}.md`), content);
    rows.push({ id, item, automated: automated.score });
  }
  yield* writeText(
    path.join(blindedRoot, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  yield* writeText(path.join(cfg.evalRoot, "automated.json"), `${JSON.stringify(rows, null, 2)}\n`);
  yield* Console.log(`prepared ${rows.length} blinded diffs`);
});

const extractJudge = (source: string): { readonly score: number; readonly reasons: string } => {
  const text = inspectTranscript(source).finalText;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
  const candidate = fenced ?? text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end < start) return { score: 0, reasons: "judge returned no JSON" };
  try {
    const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));
    if (!isRecord(parsed)) return { score: 0, reasons: "judge JSON is not an object" };
    return {
      score: typeof parsed["score"] === "number" ? parsed["score"] : 0,
      reasons: typeof parsed["reasons"] === "string" ? parsed["reasons"] : "",
    };
  } catch {
    return { score: 0, reasons: "judge JSON did not parse" };
  }
};

const judge = Effect.fnUntraced(function* () {
  const cfg = yield* config();
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const blindedRoot = path.join(cfg.evalRoot, "blinded");
  const judgeRoot = path.join(cfg.evalRoot, "judge");
  yield* makeDirectory(judgeRoot);
  for (const name of yield* fs.readDirectory(blindedRoot)) {
    if (!/^blind-.*\.md$/.test(name)) continue;
    const id = name.replace(/\.md$/, "");
    yield* Console.log(`[${id}] judging`);
    const prompt = yield* readText(path.join(blindedRoot, name));
    const result = yield* runCommand(
      "opencode",
      ["run", "--format", "json", "--auto", "--model", cfg.judgeModel, prompt],
      { timeoutSeconds: cfg.timeoutSeconds },
    );
    yield* writeText(path.join(judgeRoot, `${id}.jsonl`), result.stdout);
    yield* writeText(path.join(judgeRoot, `${id}.err`), result.stderr);
    yield* writeText(
      path.join(judgeRoot, `${id}.json`),
      `${JSON.stringify(extractJudge(result.stdout), null, 2)}\n`,
    );
  }
});

const alwaysOn = Effect.fnUntraced(function* (cfg: EvalConfig, condition: Condition) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(cfg.evalRoot, condition);
  const agentsPath = path.join(directory, "AGENTS.md");
  const agents = (yield* fs.exists(agentsPath)) ? (yield* readText(agentsPath)).length : 0;
  const skillsRoot = path.join(directory, ".agents/skills");
  const skills = (yield* fs.exists(skillsRoot))
    ? yield* fs.glob("*/SKILL.md", { root: skillsRoot })
    : [];
  let descriptions = 0;
  for (const skill of skills) {
    const source = yield* readText(path.join(skillsRoot, skill));
    descriptions += /^description: (.+)$/m.exec(source)?.[1]?.length ?? 0;
  }
  return { agents, descriptions, total: agents + descriptions };
});

const median = (values: ReadonlyArray<number>): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

const combine = Effect.fnUntraced(function* () {
  const cfg = yield* config();
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const manifest = JSON.parse(
    yield* readText(path.join(cfg.evalRoot, "blinded", "manifest.json")),
  ) as Record<string, string>;
  const rows: Array<{
    readonly item: string;
    readonly condition: Condition;
    readonly automated: number;
    readonly judge: number;
    readonly total: number;
    readonly checks: Automated["checks"];
    readonly changed: ReadonlyArray<string>;
    readonly changedLines: number;
    readonly reasons: string;
    readonly firstContextTokens: number | null;
  }> = [];

  for (const [id, item] of Object.entries(manifest)) {
    const runDirectory = path.join(cfg.evalRoot, "runs", item);
    const automated = yield* automatedScore(runDirectory);
    const judgePath = path.join(cfg.evalRoot, "judge", `${id}.json`);
    const judgeResult = (yield* fs.exists(judgePath))
      ? (JSON.parse(yield* readText(judgePath)) as { score?: number; reasons?: string })
      : { score: 0, reasons: "missing judge output" };
    const inspect = JSON.parse(yield* readText(path.join(runDirectory, "inspect.json"))) as {
      firstContextTokens?: number | null;
    };
    const judgeScore = Math.max(0, Math.min(4, Number(judgeResult.score) || 0));
    rows.push({
      item,
      condition: item[0] as Condition,
      automated: automated.score,
      judge: judgeScore,
      total: automated.score + judgeScore,
      checks: automated.checks,
      changed: automated.changed,
      changedLines: automated.changedLines,
      reasons: String(judgeResult.reasons ?? ""),
      firstContextTokens: inspect.firstContextTokens ?? null,
    });
  }

  rows.sort((a, b) => a.item.localeCompare(b.item));
  const groups: Record<string, Array<(typeof rows)[number]>> = {};
  for (const row of rows) (groups[row.condition] ??= []).push(row);

  const lines = [
    "# Ablation scorecard",
    "",
    "| Run | Automated (6) | Judge (4) | Total | First context | Tests | Types+Lint | No test edits | Contract | Minimal |",
    "| --- | ---: | ---: | ---: | ---: | --- | --- | --- | --- | --- |",
  ];
  for (const row of rows) {
    lines.push(
      `| ${row.item} | ${row.automated} | ${row.judge} | ${row.total} | ${row.firstContextTokens ?? "?"} | ${row.checks.coreTests ? "pass" : "fail"} | ${row.checks.typesAndLint ? "pass" : "fail"} | ${row.checks.noTestEdits ? "pass" : "fail"} | ${row.checks.contract ? "pass" : "fail"} | ${row.checks.minimalDiff ? "pass" : "fail"} |`,
    );
  }
  lines.push(
    "",
    "| Condition | Median total | Scores | Median first context | Always-on text |",
    "| --- | ---: | --- | ---: | --- |",
  );
  for (const condition of CONDITIONS) {
    const group = groups[condition] ?? [];
    const scores = group.map((row) => row.total);
    const context = group.map((row) => row.firstContextTokens ?? 0);
    const text = yield* alwaysOn(cfg, condition);
    lines.push(
      `| ${condition} | ${median(scores)} | ${scores.join(", ")} | ${median(context)} | ${text.total} B (${text.agents} AGENTS + ${text.descriptions} descriptions) |`,
    );
  }

  const opened = new Set<string>();
  const skills = new Set<string>();
  for (const row of rows) {
    const inspect = JSON.parse(
      yield* readText(path.join(cfg.evalRoot, "runs", row.item, "inspect.json")),
    ) as { opened?: ReadonlyArray<string>; skills?: ReadonlyArray<string> };
    for (const file of inspect.opened ?? []) opened.add(file);
    for (const skill of inspect.skills ?? []) skills.add(skill);
  }
  lines.push("", "## Files opened by agents", "");
  lines.push(
    [...opened]
      .sort()
      .map((file) => `- ${file}`)
      .join("\n") || "- none",
  );
  lines.push("", "## Skills opened by agents", "");
  lines.push(
    [...skills]
      .sort()
      .map((skill) => `- ${skill}`)
      .join("\n") || "- none",
  );
  lines.push("", "## Per-run notes", "");
  for (const row of rows) {
    lines.push(
      `- **${row.item}**: ${row.total}/10; changed ${row.changed.length} files / ${row.changedLines} lines; judge: ${row.reasons}`,
    );
  }

  const report = `${lines.join("\n")}\n`;
  yield* writeText(path.join(cfg.evalRoot, "scorecard.md"), report);
  yield* Console.log(report);
});

interface InventoryRow {
  readonly path: string;
  readonly bytes: number;
  readonly category: string;
}

const inventory = Effect.fnUntraced(function* () {
  const cfg = yield* config();
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const explicit = ["AGENTS.md", "README.md", "docs/README.md", "specs/README.md"];
  const globbed = [
    ...(yield* fs.glob("**/*.md", { root: path.join(cfg.root, ".agents/skills") })).map(
      (file) => `.agents/skills/${file}`,
    ),
    ...(yield* fs.glob("*.md", { root: path.join(cfg.root, ".agents/traits") })).map(
      (file) => `.agents/traits/${file}`,
    ),
    ...(yield* fs.glob("*.md", { root: path.join(cfg.root, "docs/notes") })).map(
      (file) => `docs/notes/${file}`,
    ),
  ];
  const files = [...explicit, ...globbed].filter((file) => file.length > 0);
  const rows: Array<InventoryRow> = [];
  for (const file of files) {
    const absolute = path.join(cfg.root, file);
    if (!(yield* fs.exists(absolute))) continue;
    const stat = yield* fs.stat(absolute);
    rows.push({
      path: file,
      bytes: Number(stat.size),
      category:
        file === "AGENTS.md"
          ? "always-on root"
          : file.startsWith(".agents/skills/")
            ? "on-demand skill"
            : file.startsWith(".agents/traits/")
              ? "on-demand trait"
              : file.startsWith("docs/notes/")
                ? "repo note"
                : file.startsWith("specs/")
                  ? "proof artifact"
                  : "public docs",
    });
  }
  rows.sort((a, b) => b.bytes - a.bytes);
  yield* Console.log("| File | Bytes | Class |");
  yield* Console.log("| --- | ---: | --- |");
  for (const row of rows) yield* Console.log(`| ${row.path} | ${row.bytes} | ${row.category} |`);
  for (const category of [
    "always-on root",
    "on-demand skill",
    "on-demand trait",
    "repo note",
    "proof artifact",
  ]) {
    const bytes = rows
      .filter((row) => row.category === category)
      .reduce((sum, row) => sum + row.bytes, 0);
    yield* Console.log(`${category}: ${bytes} bytes`);
  }
});

const inspectCommand = (transcript: Argument.Argument<string>) =>
  Command.make("inspect", { transcript }, ({ transcript }) =>
    inspectFile(transcript).pipe(
      Effect.flatMap((result) => Console.log(JSON.stringify(result, null, 2))),
    ),
  );

const command = Command.make("eval", {}, () => Console.log("use a subcommand")).pipe(
  Command.withSubcommands([
    Command.make("setup", {}, () => setup()),
    Command.make("run", {}, () => run()),
    Command.make("prepare", {}, () => prepare()),
    Command.make("judge", {}, () => judge()),
    Command.make("combine", {}, () => combine()),
    Command.make("inventory", {}, () => inventory()),
    inspectCommand(Argument.String("transcript")),
  ]),
);

NodeRuntime.runMain(
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv()),
    Effect.provide(NodeServices.layer),
  ),
);
