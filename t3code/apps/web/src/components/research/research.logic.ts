import { isProviderCheckPending } from "@t3tools/client-runtime/state/provider-instance-display";
import { planPinnedReorder } from "@t3tools/client-runtime/state/thread-sort";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { WorkflowRunEntry } from "@t3tools/contracts/settings";
import type { WorkflowRun, WorkflowStep, WorkflowTurn } from "@t3tools/contracts/workflow";
import { formatModelSlugName } from "@t3tools/shared/model";

export const RESEARCH_WORKFLOW = "research";

/** The MCP servers research can use, by the name each is saved under. */
export const RESEARCH_TOOLS = {
  undermind: {
    name: "undermind",
    config: {
      enabled: true,
      transport: {
        type: "http",
        url: "https://mcp.undermind.ai/mcp",
        headers: [],
        // Undermind registers no clients. It reads who asks from this document, in the branch gh-pages.
        oauth: { clientId: "https://zynind.github.io/Research-Orchestrator/oauth-client.json" },
      },
    },
  },
  colab: {
    name: "colab-mcp",
    config: {
      enabled: true,
      transport: {
        type: "stdio",
        command: "uvx",
        args: ["git+https://github.com/googlecolab/colab-mcp"],
        env: [],
      },
    },
  },
} as const satisfies Record<string, { readonly name: string; readonly config: McpServerConfig }>;

export const RESEARCH_STAGES = ["plan", "design", "experiments", "analysis", "paper"] as const;
export type ResearchStage = (typeof RESEARCH_STAGES)[number];
export type StageState = "done" | "current" | "ahead";

const STAGE_OF: ReadonlyArray<readonly [RegExp, ResearchStage]> = [
  [/^(intake$|machine\/|assess|inputs\/)/, "plan"],
  [/^(design|approve-design)/, "design"],
  [
    /^(implement|analyst$|run\/|explore|analyze\/|approve-main|decide\/|code\/|pilot$|main$|extra\/)/,
    "experiments",
  ],
  [/^(further-analyses|final-analysis|claims)/, "analysis"],
  [/^(literature|paper|approve-paper|unchecked-citations)/, "paper"],
];

/** The stage a step belongs to, or null for one that belongs to none. */
export const stageOfStep = (name: string): ResearchStage | null =>
  STAGE_OF.find(([pattern]) => pattern.test(name.replace(/^memory\//, "")))?.[1] ?? null;

/**
 * The work a run is at and since when, or null while it does none. An experiment runs while the
 * run itself sleeps between two looks at it, and counts from its own start.
 */
export function workAtHand(
  run: { readonly detail: string | null; readonly progress?: WorkflowRun["progress"] },
  steps: Parameters<typeof researchExperiments>[0],
  working: boolean,
): (Pick<ResearchAgent, "role" | "review"> & { readonly since: string }) | null {
  const experiment = /^sleep run\/([^/]+)\//.exec(run.detail ?? "")?.[1];
  const step = run.progress?.step;
  if (experiment === undefined) {
    return working && step ? { ...roleOf(step.name), since: step.startedAt } : null;
  }
  const since =
    researchExperiments(steps).find(({ id }) => id === experiment)?.startedAt ?? step?.startedAt;
  return since === undefined ? null : { role: `run/${experiment}`, review: false, since };
}

/** The stage each step came in. A later step never goes back to an earlier stage. */
export function stagesReached(
  steps: ReadonlyArray<Pick<WorkflowStep, "name">>,
): ReadonlyMap<string, ResearchStage> {
  let furthest = 0;
  return new Map(
    steps.map(({ name }) => {
      const stage = stageOfStep(name);
      if (stage !== null) furthest = Math.max(furthest, RESEARCH_STAGES.indexOf(stage));
      return [name, RESEARCH_STAGES[furthest] ?? "plan"];
    }),
  );
}

/** Where each stage stands: the furthest one a step reached is current until the run completes. */
export function researchStages(
  run: Pick<WorkflowRun, "status">,
  steps: ReadonlyArray<Pick<WorkflowStep, "name">>,
): ReadonlyArray<{ readonly stage: ResearchStage; readonly state: StageState }> {
  const reached = steps.reduce((furthest, { name }) => {
    const stage = stageOfStep(name);
    return stage === null ? furthest : Math.max(furthest, RESEARCH_STAGES.indexOf(stage));
  }, 0);
  return RESEARCH_STAGES.map((stage, index) => ({
    stage,
    state:
      run.status === "completed" || index < reached
        ? "done"
        : index === reached
          ? "current"
          : "ahead",
  }));
}

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[name]
    : undefined;

/** The run's project folder, or null until its first step has read it. */
export function researchFolder(
  run: Pick<WorkflowRun, "result">,
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "result">>,
): string | null {
  const folder = field(steps.find((step) => step.name === "intake")?.result, "project");
  if (typeof folder === "string") return folder;
  // Runs from before the first step recorded the folder still name it in their result.
  const pdf = field(run.result, "pdf");
  return typeof pdf === "string" ? pdf.replace(/[\\/]paper[\\/]main\.pdf$/, "") : null;
}

export interface ResearchExperiment {
  readonly id: string;
  readonly purpose: string;
  readonly state: "planned" | "running" | "succeeded" | "failed" | "lost" | "stopped";
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  /** Its time limit, or null when no plan names it. */
  readonly maxHours: number | null;
  /** Why its last attempt failed, with the end of its log. */
  readonly detail: string;
}

/**
 * The experiments in a step's result. The server sends a long result as its JSON text cut short, so
 * the whole entries are read out of that text.
 */
function plannedExperiments(result: unknown): ReadonlyArray<unknown> {
  if (typeof result !== "string") {
    const planned = field(result, "experiments");
    return Array.isArray(planned) ? planned : [];
  }
  return [...result.matchAll(/\{[^{}]*"maxHours"[^{}]*\}/g)].flatMap(([entry]) => {
    try {
      return [JSON.parse(entry) as unknown];
    } catch {
      return [];
    }
  });
}

/** The experiments the agents planned, in that order, each with how its last attempt stands. */
export function researchExperiments(
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "result" | "startedAt" | "endedAt">>,
  /** When the study ended, which stops what still ran. */
  studyEndedAt: string | null = null,
): ReadonlyArray<ResearchExperiment> {
  const found = new Map<string, ResearchExperiment>();
  for (const step of steps) {
    for (const entry of plannedExperiments(step.result)) {
      const id = field(entry, "id");
      const purpose = field(entry, "purpose");
      const maxHours = field(entry, "maxHours");
      if (typeof id !== "string") continue;
      const known = found.get(id);
      found.set(id, {
        ...(known ?? { id, state: "planned", startedAt: null, endedAt: null, detail: "" }),
        maxHours: typeof maxHours === "number" ? maxHours : (known?.maxHours ?? null),
        purpose: typeof purpose === "string" ? purpose : (known?.purpose ?? ""),
      });
    }
    const [, id, last] =
      /^run\/([^/]+)\/(?:.*\/)?(start|look|colab|result)(?:\/|$)/.exec(step.name) ?? [];
    if (id === undefined) continue;
    const known = found.get(id);
    // Reading the end of a long log can cut the result short, as with the plans above.
    const status =
      field(step.result, "status") ??
      (typeof step.result === "string"
        ? /"status"\s*:\s*"(\w+)"/.exec(step.result)?.[1]
        : undefined);
    const detail = field(step.result, "detail");
    const ended = status === "succeeded" || status === "failed" || status === "lost";
    found.set(id, {
      id,
      purpose: known?.purpose ?? "",
      state: ended
        ? status
        : last === "start" || status === "running"
          ? "running"
          : (known?.state ?? "running"),
      // Each attempt counts from its own start.
      startedAt: last === "start" ? step.startedAt : (known?.startedAt ?? step.startedAt),
      endedAt: ended ? step.endedAt : null,
      maxHours: known?.maxHours ?? null,
      detail:
        !ended || status === "succeeded"
          ? ""
          : typeof detail === "string"
            ? detail
            : (known?.detail ?? ""),
    });
  }
  return [...found.values()].map((experiment) =>
    studyEndedAt !== null && experiment.state === "running"
      ? { ...experiment, state: "stopped", endedAt: studyEndedAt }
      : experiment,
  );
}

/** `folder` as the server reads it when asked what is inside: ending in its separator. */
export const browsePath = (folder: string) =>
  folder === "~" || /[\\/]$/.test(folder)
    ? folder
    : `${folder}${folder.includes("\\") ? "\\" : "/"}`;

/** The folder that holds `folder`, or null for a drive or the root. */
export function folderAbove(folder: string): string | null {
  const path = folder.replace(/[\\/]+$/, "");
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (cut < 0) return null;
  const above = path.slice(0, cut);
  return above === "" || /^[a-z]:$/i.test(above) ? path.slice(0, cut + 1) : above;
}

const ABBREVIATION =
  /^(?:f1|f2|auc|auroc|auprc|roc|pr|mcc|mae|mse|rmse|r2|ece|iou|bleu|wer|cer|cv|oof|cpu|gpu|llm|vlm|cnn|rnn|lstm|svm|mlp|vit|bert|ocr|nlp|tfidf|lora|id|csv|json)$/i;

const inWords = (name: string) =>
  name
    .replaceAll("_", " ")
    .replace(/(?<=\p{L})\.(?=\p{L})/gu, " · ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => (ABBREVIATION.test(word) ? word.toUpperCase() : word))
    .join(" ");

/** A name from the agents' code as a person writes it: `val_macro_f1` is "Val macro F1". */
export function readableName(name: string): string {
  const words = inWords(name);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** An experiment within a sentence. Its id names a folder, so it has no spaces. */
export const experimentInText = (id: string) => inWords(id.replaceAll("-", " "));

/** An experiment on its own, as in a table. */
export const experimentName = (id: string) => readableName(id.replaceAll("-", " "));

/** A command as a list. Quotes keep a path with spaces together, and are no part of it. */
export const commandParts = (text: string): ReadonlyArray<string> =>
  (text.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []).map((part) =>
    part.replace(/"([^"]*)"|'([^']*)'/g, "$1$2"),
  );

/** `known` with one more entry for `text`, kept as one list item however many lines it has. */
export const withInstruction = (known: string, text: string) =>
  `${known.trim() === "" ? "" : `${known.trimEnd()}\n`}- ${text.trim().replaceAll(/\r?\n/g, "\n  ")}\n`;

export interface ResearchAgent {
  readonly threadId: string;
  /** The linked environment the thread is in, or null for the run's own. */
  readonly environmentId: string | null;
  /** What it was started for, and whether that is a review of it. */
  readonly role: string;
  readonly review: boolean;
  readonly working: boolean;
}

const roleOf = (step: string) => {
  const role = step.replace(/\/review\/\d+$/, "");
  return { role, review: role !== step };
};

/** The run's agents in the order they started. One that several steps went back to is one agent. */
export function researchAgents(
  steps: ReadonlyArray<
    Pick<WorkflowStep, "name" | "kind" | "status" | "threadId" | "environmentId">
  >,
): ReadonlyArray<ResearchAgent> {
  const found = new Map<string, ResearchAgent>();
  for (const step of steps) {
    if (step.kind !== "agent" || step.threadId === null) continue;
    const known = found.get(step.threadId);
    found.set(step.threadId, {
      ...(known ?? {
        threadId: step.threadId,
        environmentId: step.environmentId,
        ...roleOf(step.name),
      }),
      working: step.status === "running",
    });
  }
  return [...found.values()];
}

export interface ResearchTeam {
  readonly stage: ResearchStage;
  /** Who does the work. */
  readonly lead: ResearchAgent;
  /** Who reviews or compares that work, in the order they started. */
  readonly helpers: ReadonlyArray<ResearchAgent>;
}

/** Whether an agent only judges what another one made. */
const judges = ({ role, review }: ResearchAgent) =>
  review || /^code\/.*\/compare$|\/drafts$|\/council\/critic\/\w+$/.test(role);

/** The agents by whose work they are on, in the order of the stages. */
export function researchTeams(
  steps: Parameters<typeof researchAgents>[0],
): ReadonlyArray<ResearchTeam> {
  const teams = new Map<string, ResearchTeam & { readonly helpers: Array<ResearchAgent> }>();
  /** Which agent did each step. A lead comes back in later steps, under other names. */
  const leadOf = new Map<string, string>();
  for (const agent of researchAgents(steps)) {
    if (judges(agent)) continue;
    // The analyst reads in first, while the experiments are still being made.
    const stage = agent.role === "analyst" ? "analysis" : (stageOfStep(agent.role) ?? "plan");
    teams.set(agent.threadId, { stage, lead: agent, helpers: [] });
  }
  for (const { name, threadId } of steps) {
    if (threadId !== null && teams.has(threadId)) leadOf.set(name, threadId);
  }
  const coder = [...leadOf].find(([name]) => name.startsWith("implement/"))?.[1];
  let last: string | undefined;
  for (const agent of researchAgents(steps)) {
    if (teams.has(agent.threadId)) {
      last = agent.threadId;
      continue;
    }
    let work = agent.role;
    while (work.includes("/") && !leadOf.has(work)) work = work.slice(0, work.lastIndexOf("/"));
    const lead = leadOf.get(work) ?? (work === "code" ? coder : undefined) ?? last;
    const team = lead === undefined ? undefined : teams.get(lead);
    if (team === undefined) {
      teams.set(agent.threadId, {
        stage: stageOfStep(agent.role) ?? "plan",
        lead: agent,
        helpers: [],
      });
    } else team.helpers.push(agent);
  }
  return RESEARCH_STAGES.flatMap((stage) =>
    [...teams.values()].filter((team) => team.stage === stage),
  );
}

/** The chats with a study's Orchestrator, newest first. */
export const chatsOf = (entry: WorkflowRunEntry | undefined): ReadonlyArray<string> =>
  entry?.chats ?? (entry?.askThread === undefined ? [] : [entry.askThread]);

/** A piece of work the Orchestrator added to a study. scripts/control.mjs writes them. */
export interface StudyTask {
  readonly id: string;
  /** The step whose agent leads that part of the work. */
  readonly lead: string;
  readonly stage: ResearchStage;
  readonly title: string;
  readonly threadId: string | null;
  /** Who does it: an agent, the Orchestrator itself, or the study's own agent at its turn. */
  readonly by: "agent" | "orchestrator" | "workflow";
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly failed: boolean;
}

const TASK_LEADS: Readonly<Record<string, readonly [lead: string, stage: ResearchStage]>> = {
  plan: ["assess", "plan"],
  design: ["design", "design"],
  experiments: ["implement/data", "experiments"],
  analysis: ["analyst", "analysis"],
  literature: ["literature", "paper"],
  paper: ["paper", "paper"],
};

/** The tasks in .research/tasks.json. An entry that is not one is left out. */
export function studyTasks(contents: string): ReadonlyArray<StudyTask> {
  let entries: unknown;
  try {
    entries = JSON.parse(contents);
  } catch {
    return [];
  }
  return (Array.isArray(entries) ? entries : []).flatMap((entry: unknown) => {
    const text = (name: string) => {
      const value = field(entry, name);
      return typeof value === "string" ? value : null;
    };
    const [id, title, startedAt, by] = [text("id"), text("title"), text("startedAt"), text("by")];
    const place = TASK_LEADS[text("stage") ?? ""];
    if (id === null || title === null || startedAt === null || place === undefined) return [];
    if (by !== "agent" && by !== "orchestrator" && by !== "workflow") return [];
    return [
      {
        id,
        title,
        startedAt,
        by,
        lead: place[0],
        stage: place[1],
        threadId: text("threadId"),
        endedAt: text("endedAt"),
        failed: field(entry, "failed") === true,
      },
    ];
  });
}

/** The latest task added to a study that is still worked on. It goes on beside the study, also after its end. */
export const addedWork = (tasks: ReadonlyArray<StudyTask>): StudyTask | null =>
  tasks.findLast(({ by, endedAt }) => by !== "workflow" && endedAt === null) ?? null;

/** The tasks, where one whose agent has stopped has ended too, also when nobody wrote that down. */
export const settleTasks = (
  tasks: ReadonlyArray<StudyTask>,
  stoppedAt: (threadId: string) => string | null,
): ReadonlyArray<StudyTask> =>
  tasks.map((task) => {
    if (task.endedAt !== null || task.threadId === null) return task;
    const stopped = stoppedAt(task.threadId);
    return stopped !== null && Date.parse(stopped) > Date.parse(task.startedAt)
      ? { ...task, endedAt: stopped }
      : task;
  });

/** Who the chat shows when nobody is picked: the agent at work, else the last one that worked. */
export function agentToFollow(steps: Parameters<typeof researchAgents>[0]): string | null {
  const agents = steps.filter((step) => step.kind === "agent" && step.threadId !== null);
  return (agents.findLast((step) => step.status === "running") ?? agents.at(-1))?.threadId ?? null;
}

type ListedRun = Pick<WorkflowRun, "runId" | "updatedAt" | "endedAt" | "status">;

/** Whether the run stopped for the person, or ended, after they last opened it. */
export function isUnread(
  run: ListedRun,
  entry: WorkflowRunEntry | undefined,
  asks: boolean,
): boolean {
  if (entry?.seenAt === "") return true;
  // The person cancelled it themselves.
  if (run.status === "cancelled") return false;
  if (run.endedAt === null && !asks && run.status !== "paused") return false;
  return entry?.seenAt === undefined || entry.seenAt < (run.endedAt ?? run.updatedAt);
}

export interface ResearchNews {
  /** Differs for each thing worth telling, so none is told twice. */
  readonly key: string;
  readonly runId: string;
  readonly kind: "decision" | "paused" | "finished" | "stopped";
}

/** What a person should hear about: open questions, and runs that paused or ended by themselves. */
export function researchNews(
  nodes: ReadonlyArray<{
    readonly run: Pick<WorkflowRun, "runId" | "status" | "pauses" | "resumesAt" | "endedAt">;
    readonly questions: ReadonlyArray<{ readonly name: string; readonly askedAt: string }>;
  }>,
): ReadonlyArray<ResearchNews> {
  return nodes.flatMap(({ run, questions }) => {
    const { runId, status } = run;
    const news = questions.map(({ name, askedAt }): ResearchNews => ({
      key: `${runId}:${name}:${askedAt}`,
      runId,
      kind: "decision",
    }));
    if (status === "paused" && run.resumesAt === null) {
      news.push({ key: `${runId}:paused:${run.pauses}`, runId, kind: "paused" });
    }
    if (status === "completed" || status === "stopped") {
      news.push({
        key: `${runId}:${run.endedAt}`,
        runId,
        kind: status === "completed" ? "finished" : "stopped",
      });
    }
    return news;
  });
}

export const isSnoozed = (entry: WorkflowRunEntry | undefined, nowMs: number) =>
  entry?.snoozedUntil !== undefined && Date.parse(entry.snoozedUntil) > nowMs;

/** The list in its sections. Removed runs are in none, and one in several is in the first. */
export function arrangeRuns<Node extends { readonly run: ListedRun }>(
  nodes: ReadonlyArray<Node>,
  entries: Readonly<Record<string, WorkflowRunEntry>>,
  nowMs: number,
) {
  const sections = {
    pinned: [] as Array<Node>,
    active: [] as Array<Node>,
    snoozed: [] as Array<Node>,
    settled: [] as Array<Node>,
  };
  for (const node of nodes) {
    const entry = entries[node.run.runId];
    if (entry?.removed) continue;
    const section = isSnoozed(entry, nowMs)
      ? "snoozed"
      : entry?.settled
        ? "settled"
        : entry?.pinned
          ? "pinned"
          : "active";
    sections[section].push(node);
  }
  const orderOf = (node: Node) => entries[node.run.runId]?.order ?? "";
  const byOrder = (a: Node, b: Node) =>
    orderOf(a) < orderOf(b) ? -1 : orderOf(a) > orderOf(b) ? 1 : 0;
  sections.pinned.sort(byOrder);
  sections.active.sort(byOrder);
  return sections;
}

/** What to save after a run is dropped on another: it takes that place, and is pinned if that one is. */
export function dropRun(
  { pinned, active }: Readonly<Record<"pinned" | "active", ReadonlyArray<string>>>,
  entries: Readonly<Record<string, WorkflowRunEntry>>,
  movedId: string,
  overId: string,
): Record<string, WorkflowRunEntry> {
  const ids = [...pinned, ...active];
  const from = ids.indexOf(movedId);
  const to = ids.indexOf(overId);
  if (from === -1 || to === -1 || from === to) return {};
  const pins = pinned.includes(overId);
  const orderedIds = ids
    .toSpliced(from, 1)
    .toSpliced(to, 0, movedId)
    .filter((id) => id === movedId || pinned.includes(id) === pins);
  const saved = Object.fromEntries(
    planPinnedReorder({
      orderedIds,
      keysById: new Map(orderedIds.map((id) => [id, entries[id]?.order])),
      movedId,
    }).map(({ id, orderKey }) => [id, { ...entries[id], order: orderKey }]),
  );
  const { pinned: _, ...moved } = saved[movedId] ?? { ...entries[movedId] };
  return { ...saved, [movedId]: pins ? { ...moved, pinned: true } : moved };
}

/** The title a LaTeX paper gives itself, as plain text. */
export function paperTitle(tex: string): string | null {
  const start = /\\title\s*(?:\[[^\]]*\])?\s*\{/.exec(tex);
  if (start === null) return null;
  const from = start.index + start[0].length;
  let depth = 1;
  let end = from;
  for (; end < tex.length && depth > 0; end++) {
    if (tex[end] === "\\") end++;
    else if (tex[end] === "{") depth++;
    else if (tex[end] === "}") depth--;
  }
  const title = tex
    .slice(from, end - 1)
    .replace(/(?<!\\)%.*$/gm, "")
    .replace(/\\(?:thanks|footnote)\{[^{}]*\}/g, "")
    .replace(/\\\\(?:\[[^\]]*\])?/g, " ")
    .replace(/\\([%&$#_])/g, "$1")
    .replace(/\\[a-zA-Z]+\*?/g, "")
    .replace(/[{}]/g, "")
    .replace(/~/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return title === "" ? null : title;
}

/** The title the plan's evaluation gave the study. A long result arrives as cut JSON text. */
export function studyTitle(
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "result">>,
): string | null {
  const result = steps.findLast(
    (step) => /^assess(\/\d+)?$/.test(step.name) && step.result !== null,
  )?.result;
  if (typeof result !== "string") {
    const title = field(result, "title");
    return typeof title === "string" && title.trim() !== "" ? title.trim() : null;
  }
  const found = /"title"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(result)?.[1];
  return found === undefined ? null : (JSON.parse(found) as string).trim() || null;
}

/** Whether the release `tag` came after `installed`. Both are a date, with .2, .3 later that day. */
export function isNewerRelease(tag: string, installed: string): boolean {
  const [latest, own] = [tag, installed].map((name) =>
    /^(\d{4}-\d{2}-\d{2})(?:\.(\d+))?$/.exec(name),
  );
  if (!latest?.[1] || !own?.[1]) return false;
  return latest[1] === own[1] ? Number(latest[2] ?? 1) > Number(own[2] ?? 1) : latest[1] > own[1];
}

/** One key for one folder. Windows ignores case and accepts both slashes; research.ps1 does the same. */
export const folderKey = (folder: string): string =>
  /^(?:[a-z]:|\\\\)/i.test(folder) ? folder.replaceAll("/", "\\").toLowerCase() : folder;

/** The model as its provider names it. */
export const modelLabel = (
  { instanceId, model }: Pick<ModelSelection, "instanceId" | "model">,
  providers: ReadonlyArray<{
    readonly instanceId: ServerProvider["instanceId"];
    readonly models: ReadonlyArray<Pick<ServerProvider["models"][number], "slug" | "name">>;
  }>,
): string =>
  providers
    .find((provider) => provider.instanceId === instanceId)
    ?.models.find(({ slug }) => slug === model)?.name ?? formatModelSlugName(model);

export type ActivityWork =
  | {
      readonly type: "agent" | "tookOver";
      readonly step: string;
      /** A review by the provider that did the work, because no other could take it. */
      readonly ownWork: boolean;
    }
  | { readonly type: "limit"; readonly resumesAt: string | null }
  | { readonly type: "read" }
  | { readonly type: "machine"; readonly problems: number }
  | {
      readonly type: "experiment";
      readonly id: string;
      readonly attempt: number;
      readonly state: "running" | "succeeded" | "failed" | "lost";
    }
  | {
      readonly type: "check";
      readonly what: "claims" | "citations" | "compile";
      readonly problems: number;
    }
  | { readonly type: "ask" }
  | { readonly type: "asked"; readonly role: string; readonly review: boolean }
  | { readonly type: "task"; readonly title: string; readonly inserted: boolean }
  | { readonly type: "answer"; readonly choice: string; readonly reason: string };

export interface Activity {
  readonly key: string;
  readonly at: string;
  readonly endedAt: string | null;
  /** A model by its provider, or which part of the program did it. */
  readonly by:
    | { readonly instanceId: string | null; readonly model: string | null }
    | "python"
    | "coordinator"
    | "orchestrator"
    | "person";
  readonly work: ActivityWork;
  readonly stage: ResearchStage;
  readonly failed: boolean;
  readonly threadId: string | null;
}

/**
 * What happened, one row per piece of work, oldest first: each agent turn under the model that ran
 * it, each attempt of an experiment, and what the coordinator checked or asked.
 */
export function researchActivity(
  steps: ReadonlyArray<WorkflowStep>,
  turns: ReadonlyArray<WorkflowTurn>,
  /** When the study ended, which ends what was still under way. */
  studyEndedAt: string | null = null,
): ReadonlyArray<Activity> {
  const rows: Array<Activity> = [];
  const experiments = new Map<string, number>();
  const reached = stagesReached(steps);
  // Agents work one after another, so a review is of what the agent before it did.
  let author: string | null = null;
  for (const step of steps) {
    const base = {
      key: step.name,
      stage: reached.get(step.name) ?? "plan",
      at: step.startedAt,
      endedAt: step.endedAt,
      failed: step.status === "failed",
      threadId: step.threadId,
    };
    if (step.kind === "agent") {
      const own = turns.filter(
        (turn) =>
          turn.threadId === step.threadId &&
          (turn.endedAt === null || turn.endedAt >= step.startedAt) &&
          (step.endedAt === null || turn.startedAt <= step.endedAt),
      );
      if (own.length === 0) {
        rows.push({
          ...base,
          by: { instanceId: null, model: null },
          work: { type: "agent", step: step.name, ownWork: false },
        });
      }
      const review = agentWork(step.name).type === "review";
      own.forEach((turn, index) => {
        const by = { instanceId: turn.instanceId, model: turn.model };
        // A turn that only answers a message of the person is part of the same work.
        if (index === 0 || turn.tookOver) {
          const until = own.slice(index + 1).find(({ tookOver }) => tookOver);
          rows.push({
            ...base,
            key: `${step.name}#${index}`,
            at: index === 0 ? step.startedAt : turn.startedAt,
            endedAt: until === undefined ? step.endedAt : turn.endedAt,
            failed: base.failed && until === undefined,
            by,
            work: {
              type: turn.tookOver && index > 0 ? "tookOver" : "agent",
              step: step.name,
              ownWork: review && turn.instanceId === author,
            },
          });
        }
        if (turn.limited && turn.endedAt !== null) {
          rows.push({
            ...base,
            key: `${step.name}#${index}/limit`,
            at: turn.endedAt,
            endedAt: turn.endedAt,
            by,
            work: { type: "limit", resumesAt: turn.resumesAt },
          });
        }
      });
      if (!review) author = own.at(-1)?.instanceId ?? null;
      continue;
    }
    if (step.kind === "ask") {
      const choice = field(step.result, "choice");
      const reason = field(step.result, "reason");
      rows.push({
        ...base,
        by: "coordinator",
        work: { type: "ask" },
      });
      if (step.endedAt !== null && typeof choice === "string") {
        rows.push({
          ...base,
          key: `${step.name}/answer`,
          at: step.endedAt,
          by: "person",
          work: { type: "answer", choice, reason: typeof reason === "string" ? reason : "" },
        });
      }
      continue;
    }
    if (step.kind !== "step") continue;
    const problems = Array.isArray(step.result) ? step.result.length : 0;
    const check = /(?:^|\/)(claims(?:-reviewed)?|citations|compile)\/check\/\d+$/.exec(
      step.name,
    )?.[1];
    const run = /^run\/([^/]+)\/(\d+)\/(start|look|result)(?:\/|$)/.exec(step.name);
    if (step.name === "intake") rows.push({ ...base, by: "coordinator", work: { type: "read" } });
    else if (/^machine\/\d+$/.test(step.name) && problems > 0)
      rows.push({ ...base, by: "coordinator", work: { type: "machine", problems } });
    else if (check !== undefined && step.endedAt !== null)
      rows.push({
        ...base,
        by: "coordinator",
        work: {
          type: "check",
          what: check === "citations" || check === "compile" ? check : "claims",
          problems,
        },
      });
    else if (run) {
      const [, id = "", attempt = "1", part] = run;
      const key = `run/${id}/${attempt}`;
      // An agent runs a Colab experiment, and its own row says so.
      if (part === "result") continue;
      const at = experiments.get(key);
      if (at === undefined) {
        experiments.set(key, rows.length);
        rows.push({
          ...base,
          key,
          endedAt: null,
          by: "python",
          work: { type: "experiment", id, attempt: Number(attempt), state: "running" },
        });
      } else {
        const status = field(step.result, "status");
        if (status === "succeeded" || status === "failed" || status === "lost") {
          rows[at] = {
            ...rows[at]!,
            endedAt: step.endedAt,
            failed: status === "failed",
            work: { type: "experiment", id, attempt: Number(attempt), state: status },
          };
        }
      }
    }
  }
  // After the study, a turn is something the person asked of an agent in its own chat.
  const over = steps.every(({ endedAt }) => endedAt !== null) ? steps.at(-1)?.endedAt : null;
  for (const turn of over ? turns : []) {
    const step = steps.find(({ threadId }) => threadId === turn.threadId);
    if (step === undefined || !over || turn.startedAt <= over) continue;
    rows.push({
      key: `${turn.threadId}@${turn.startedAt}`,
      stage: stageOfStep(step.name) ?? "plan",
      at: turn.startedAt,
      endedAt: turn.endedAt,
      failed: false,
      threadId: turn.threadId,
      by: { instanceId: turn.instanceId, model: turn.model },
      work: { type: "asked", ...roleOf(step.name) },
    });
  }
  const colab = new Set(
    steps.flatMap(({ name }) => /^(run\/[^/]+\/\d+)\/colab$/.exec(name)?.[1] ?? []),
  );
  return rows
    .filter(({ key, by }) => by !== "python" || !colab.has(key))
    .map((row) =>
      studyEndedAt !== null && row.by === "python" && row.endedAt === null
        ? { ...row, endedAt: studyEndedAt }
        : row,
    )
    .sort((left, right) => left.at.localeCompare(right.at));
}

/** What a run was given, as opposed to what it found. */
const SETUP = /config|param|setting|version|seed|split|args|environment/i;

/**
 * The numbers of a metrics file worth showing, by their path: its `summary` when the experiment
 * wrote one, else every number outside its setup and its lists, which hold one row per fit or epoch.
 */
export function metricNumbers(metrics: unknown): ReadonlyArray<readonly [string, number]> {
  const numbers = (value: unknown, path: string): ReadonlyArray<readonly [string, number]> => {
    if (typeof value === "number") return [[path, value]];
    if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
    return Object.entries(value).flatMap(([key, inner]) =>
      SETUP.test(key) ? [] : numbers(inner, path === "" ? key : `${path}.${key}`),
    );
  };
  const summary = numbers(field(metrics, "summary"), "");
  return summary.length > 0 ? summary : numbers(metrics, "");
}

/** What an agent step does; `of` names the work it belongs to. */
export type AgentWork =
  | {
      readonly type: "review" | "fix" | "compare" | "drafts" | "restore" | "work" | "again";
      readonly of: string;
    }
  | { readonly type: "repair" | "colab"; readonly of: string }
  /** One of the council that judges the paper; `of` is its side. */
  | { readonly type: "critic" | "answer" | "check"; readonly of: string };

export function agentWork(step: string): AgentWork {
  const experiment = /^run\/([^/]+)\/\d+\/(repair|colab)$/.exec(step);
  if (experiment) {
    return { type: experiment[2] === "colab" ? "colab" : "repair", of: experiment[1] ?? "" };
  }
  const council = /^paper\/council\/(critic|answer|check)\/(\w+)(?:\/\d+)?$/.exec(step);
  if (council) return { type: council[1] as "critic" | "answer" | "check", of: council[2] ?? "" };
  const round = /^(.+)\/(review|fix)\/\d+(?:\/more\/\d+)?$/.exec(step);
  if (round) return { type: round[2] === "review" ? "review" : "fix", of: round[1] ?? "" };
  if (/^code\/.+\/compare$/.test(step)) return { type: "compare", of: step };
  const draft = /^paper(?:\/revised\/\d+)?\/(drafts|restore)$/.exec(step);
  if (draft) return { type: draft[1] === "drafts" ? "drafts" : "restore", of: "paper" };
  const again = /^(assess|design\/revise|paper\/revise)\/\d+$/.exec(step);
  if (again) return { type: "again", of: again[1]?.split("/")[0] ?? "" };
  return { type: "work", of: step };
}

export type ResearchDocument =
  | "memory"
  | "assessment"
  | "plan"
  | "ideas"
  | "literature"
  | "story"
  | "analysis";

/** Where the agents keep each document, and the step that first writes it. */
export const RESEARCH_DOCUMENTS: Record<
  ResearchDocument,
  { readonly path: string; readonly writtenBy: RegExp }
> = {
  memory: { path: ".research/STATE.md", writtenBy: /^intake$/ },
  assessment: { path: ".research/assessment.md", writtenBy: /^assess$/ },
  plan: { path: ".research/plan.md", writtenBy: /^design$/ },
  ideas: { path: ".research/ideas.md", writtenBy: /^explore\/baseline$/ },
  literature: { path: ".research/literature.md", writtenBy: /^literature$/ },
  analysis: { path: ".research/analysis/final.md", writtenBy: /^final-analysis$/ },
  story: { path: ".research/paper-plan.md", writtenBy: /^paper-plan$/ },
};

/** The documents the study has so far, the shared notes first. */
export const researchDocuments = (
  steps: ReadonlyArray<Pick<WorkflowStep, "name" | "endedAt">>,
): ReadonlyArray<ResearchDocument> =>
  (Object.keys(RESEARCH_DOCUMENTS) as ReadonlyArray<ResearchDocument>).filter((document) =>
    steps.some(
      ({ name, endedAt }) => endedAt !== null && RESEARCH_DOCUMENTS[document].writtenBy.test(name),
    ),
  );

/** What a person wants to read before answering the question. */
export function documentsForQuestion(name: string): ReadonlyArray<ResearchDocument> {
  if (name.startsWith("inputs/")) return ["assessment"];
  if (name.startsWith("approve-design/")) return ["plan", "assessment"];
  if (name.startsWith("approve-main") || name.startsWith("decide/")) return ["plan"];
  if (name.startsWith("approve-paper-plan/")) return ["story", "analysis", "literature"];
  if (name.startsWith("approve-paper/")) return ["story", "analysis", "literature"];
  return [];
}

/**
 * Whether an agent can do the work. While the server still looks for the agents on the computer,
 * their absence says nothing.
 */
export function agentsReady(
  providers: ReadonlyArray<ServerProvider>,
  route: { readonly defaultModelSelection: ModelSelection | null },
): "ready" | "checking" | "none" {
  if (route.defaultModelSelection !== null) return "ready";
  return providers.length === 0 ||
    providers.some((provider) => provider.enabled && isProviderCheckPending(provider))
    ? "checking"
    : "none";
}

/** The rows with what the Orchestrator added, each at its time and under its stage. */
export function withTasks(
  rows: ReadonlyArray<Activity>,
  tasks: ReadonlyArray<StudyTask>,
): ReadonlyArray<Activity> {
  const added = tasks.map((task): Activity => ({
    key: task.id,
    at: task.startedAt,
    // The study's own agent does an inserted one, in rows of its own.
    endedAt: task.by === "workflow" ? task.startedAt : task.endedAt,
    by: "orchestrator",
    work: { type: "task", title: task.title, inserted: task.by === "workflow" },
    stage: task.stage,
    failed: task.failed,
    threadId: task.threadId,
  }));
  // What the Orchestrator told an agent is a task already.
  const told = (row: Activity) =>
    row.work.type === "asked" &&
    tasks.some(
      ({ threadId, startedAt, endedAt }) =>
        threadId === row.threadId && startedAt <= row.at && (endedAt === null || row.at <= endedAt),
    );
  return added.length === 0
    ? rows
    : [...rows.filter((row) => !told(row)), ...added].sort((a, b) => a.at.localeCompare(b.at));
}
