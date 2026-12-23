import type {
  ModelSelection,
  ServerProvider,
  WorkflowRun,
  WorkflowRunEntry,
  WorkflowStep,
} from "@t3tools/contracts";
import { formatModelSlugName } from "@t3tools/shared/model";

export const RESEARCH_WORKFLOW = "research";

export const RESEARCH_STAGES = ["plan", "design", "experiments", "analysis", "paper"] as const;
export type ResearchStage = (typeof RESEARCH_STAGES)[number];
export type StageState = "done" | "current" | "ahead";

const STAGE_OF: ReadonlyArray<readonly [RegExp, ResearchStage]> = [
  [/^(intake$|assess|inputs\/)/, "plan"],
  [/^(design|approve-design)/, "design"],
  [/^(implement|analyst$|run\/|analyze\/|approve-main|pilot$|main$)/, "experiments"],
  [/^(final-analysis|claims)/, "analysis"],
  [/^(paper|approve-paper|unchecked-citations)/, "paper"],
];

/** The stage a step belongs to, or null for one that belongs to none. */
export const stageOfStep = (name: string): ResearchStage | null =>
  STAGE_OF.find(([pattern]) => pattern.test(name.replace(/^memory\//, "")))?.[1] ?? null;

/** The stage a run works on, also while it sleeps between two looks at a running experiment. */
export function stageAtWork(
  run: { readonly detail: string | null; readonly progress?: WorkflowRun["progress"] },
  working: boolean,
): ResearchStage | null {
  const step = working ? run.progress?.step?.name : /^sleep (.+)$/.exec(run.detail ?? "")?.[1];
  return step === undefined ? null : stageOfStep(step);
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
  readonly state: "planned" | "running" | "succeeded" | "failed" | "lost";
  readonly startedAt: string | null;
  readonly endedAt: string | null;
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
): ReadonlyArray<ResearchExperiment> {
  const found = new Map<string, ResearchExperiment>();
  for (const step of steps) {
    for (const entry of plannedExperiments(step.result)) {
      const id = field(entry, "id");
      const purpose = field(entry, "purpose");
      if (typeof id !== "string") continue;
      const known = found.get(id);
      found.set(id, {
        ...(known ?? { id, state: "planned", startedAt: null, endedAt: null }),
        purpose: typeof purpose === "string" ? purpose : (known?.purpose ?? ""),
      });
    }
    const [, id, last] =
      /^run\/([^/]+)\/(?:.*\/)?(start|look|colab|result)(?:\/|$)/.exec(step.name) ?? [];
    if (id === undefined) continue;
    const known = found.get(id);
    const status = field(step.result, "status");
    const ended = status === "succeeded" || status === "failed" || status === "lost";
    found.set(id, {
      id,
      purpose: known?.purpose ?? "",
      state: ended
        ? status
        : last === "start" || status === "running"
          ? "running"
          : (known?.state ?? "running"),
      startedAt: known?.startedAt ?? step.startedAt,
      endedAt: ended ? step.endedAt : null,
    });
  }
  return [...found.values()];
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
        role: step.name.replace(/\/review\/\d+$/, ""),
        review: /\/review\/\d+$/.test(step.name),
      }),
      working: step.status === "running",
    });
  }
  return [...found.values()];
}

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
  return sections;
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
