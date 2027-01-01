import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { workflowRunState, type WorkflowRunNode } from "@t3tools/client-runtime/workflows";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowStep, WorkflowTurn } from "@t3tools/contracts/workflow";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, ListPlusIcon, PlusIcon, WaypointsIcon } from "lucide-react";
import { type MouseEvent, useState, type ReactNode } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { useClientSettings } from "../../hooks/useSettings";
import { useThreadActions } from "../../hooks/useThreadActions";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { readThreadShell } from "../../state/entities";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import WorkflowThreadPane from "../workflows/WorkflowThreadPane";
import { AgentIcon } from "./AgentIcon";
import { NewOrchestratorChat, useThreadRow } from "./Orchestrator";
import { ResearchQuestion } from "./ResearchDocuments";
import {
  agentToFollow,
  chatsOf,
  experimentInText,
  readableName,
  RESEARCH_STAGES,
  researchTeams,
  stageOfStep,
  workAtHand,
  type ResearchAgent,
  type StudyTask,
} from "./research.logic";
import { useStageLabels } from "./useStageLabels";
import { StudyStatus } from "./StudyStatus";
import { useResearchActions } from "./useResearchActions";
import { Elapsed, WorkingIcon } from "./Working";

/** A piece of work in words. `role` is its step without the review round; `part` names one part. */
export function useWorkName() {
  const gt = useGT();
  const stages = useStageLabels();
  return (role: string, part: boolean): string => {
    const [first = role, second] = role.split("/");
    const stage = stageOfStep(role);
    const side = /^paper\/council(?:\/\w+\/(\w+))?/.exec(role);
    if (side) {
      const sides: Record<string, string> = {
        evidence: gt`Council: evidence`,
        visuals: gt`Council: figures and layout`,
        story: gt`Council: story`,
      };
      return sides[side[1] ?? ""] ?? gt`Council`;
    }
    const names: Record<string, string> = {
      assess: gt`Plan evaluation`,
      design: gt`Experiment design`,
      implement: gt`Experiment code`,
      analyst: gt`Analysis`,
      analyze: gt`Analysis`,
      explore: gt`Search for a better method`,
      "further-analyses": gt`Further analyses`,
      "final-analysis": gt`Final analysis`,
      literature: gt`Literature`,
      paper: role.endsWith("/drafts")
        ? gt`Comparison of the drafts`
        : role.endsWith("/language")
          ? gt`Language of the paper`
          : gt`Paper`,
      "paper-plan": gt`Paper plan`,
      claims: gt`Numbers in the paper`,
      "claims-reviewed": gt`Numbers in the paper`,
      citations: gt`Citations`,
      compile: gt`Paper layout`,
      code: role.endsWith("/compare") ? gt`Effect of code changes` : gt`Code changes`,
      run: gt`Experiment ${{ id: experimentInText(second ?? "") }}`,
    };
    const parts: Record<string, string> = {
      data: gt`Data and preprocessing`,
      methods: gt`Models and methods`,
      pipeline: gt`Training and evaluation`,
    };
    // One agent writes all the parts; each has its own reviewer.
    return (
      (part && first === "implement" ? parts[second ?? ""] : undefined) ??
      names[first] ??
      (stage === null ? readableName(first) : stages[stage])
    );
  };
}

export function useAgentLabel() {
  const gt = useGT();
  const nameOf = useWorkName();
  return ({ role, review }: Pick<ResearchAgent, "role" | "review">): string =>
    review ? gt`Review: ${{ work: nameOf(role, true) }}` : nameOf(role, false);
}

/** What `thread` in the address says for a new chat with the Orchestrator. */
const ASK = "ask";

const rowClass = (shown: boolean) =>
  cn(
    "flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    shown ? "bg-accent font-medium" : "text-muted-foreground",
  );

/** Several of one name are told apart by their number. */
const numbered = (names: ReadonlyArray<string>) =>
  names.map((name, at) =>
    names.filter((other) => other === name).length < 2
      ? name
      : `${name} ${names.slice(0, at + 1).filter((other) => other === name).length}`,
  );

/** An item under another, with the line down to it and on to the next. */
function Branch({ last, children }: { readonly last: boolean; readonly children: ReactNode }) {
  return (
    <li className="relative flex ps-7">
      <span
        aria-hidden
        className="absolute start-4 top-0 h-1/2 w-2.5 rounded-es-md border-s border-b border-muted-foreground/40"
      />
      {last ? null : (
        <span
          aria-hidden
          className="absolute inset-y-0 start-4 border-s border-muted-foreground/40"
        />
      )}
      {children}
    </li>
  );
}

/** The menu of a chat with the Orchestrator. */
function useChatMenu(
  environmentId: EnvironmentId,
  runId: string,
  onDeleted: (threadId: string) => void,
) {
  const gt = useGT();
  const m = useMessages();
  const { removeChat } = useResearchActions(environmentId);
  const { deleteThread } = useThreadActions();
  const confirmDelete = useClientSettings((settings) => settings.confirmThreadDelete);
  return async (threadId: string, title: string, event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const source = contextMenuSourceOf(event);
    const box = event.currentTarget.getBoundingClientRect();
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        [{ id: "delete", label: gt`Delete`, destructive: true }],
        source === "keyboard"
          ? { x: box.left, y: box.bottom }
          : { x: event.clientX, y: event.clientY },
        source,
      ),
    );
    if (clicked._tag === "Failure" || clicked.value !== "delete") return;
    if (confirmDelete) {
      const confirmed = await settlePromise(() =>
        api.dialogs.confirm(
          [
            gt`Delete thread "${{ title }}"?`,
            gt`This permanently clears conversation history for this thread.`,
          ].join("\n"),
          { variant: "destructive" },
        ),
      );
      if (confirmed._tag === "Failure" || !confirmed.value) return;
    }
    const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
    const there = readThreadShell(ref) !== null;
    const deleted = await deleteThread(ref);
    // A thread that is gone all the same only failed at cleaning up, which said so itself.
    if (deleted._tag === "Failure" && !(there && readThreadShell(ref) === null)) {
      if (isAtomCommandInterrupted(deleted)) return;
      toastManager.add({
        type: "error",
        title: gt`Failed to delete thread`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(deleted), m) ?? gt`An error occurred.`,
      });
      return;
    }
    removeChat(runId, threadId);
    onDeleted(threadId);
  };
}

/** One chat with the Orchestrator, by the title of its thread. */
function ChatRow({
  environmentId,
  threadId,
  shown,
  onPick,
  onMenu,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly shown: boolean;
  readonly onPick: () => void;
  readonly onMenu: (threadId: string, title: string, event: MouseEvent<HTMLElement>) => void;
}) {
  const gt = useGT();
  const shell = useThreadRow(environmentId, threadId);
  const title = shell?.title ?? gt`Chat`;
  const working = shell?.latestRun != null && shell.latestRun.completedAt === null;
  return (
    <button
      type="button"
      aria-current={shown ? "true" : undefined}
      className={cn(rowClass(shown), working && "font-medium text-info-foreground")}
      onClick={onPick}
      onContextMenu={(event) => onMenu(threadId, title, event)}
    >
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {working ? <WorkingIcon /> : null}
    </button>
  );
}

/** A piece of work the Orchestrator added, under the agent of its stage. */
function TaskRow({
  environmentId,
  task,
  shown,
  onPick,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: StudyTask;
  readonly shown: boolean;
  readonly onPick: () => void;
}) {
  const shell = useThreadRow(environmentId, task.threadId);
  const inserted = task.by === "workflow";
  const working = !inserted && task.endedAt === null;
  return (
    <button
      type="button"
      aria-current={shown ? "true" : undefined}
      className={cn(
        rowClass(shown),
        working && "font-medium text-info-foreground",
        task.failed && "text-destructive-foreground",
      )}
      onClick={onPick}
    >
      {shell === null ? (
        <ListPlusIcon aria-hidden className="size-3.5 shrink-0" />
      ) : (
        <AgentIcon environmentId={environmentId} instanceId={shell.modelSelection.instanceId} />
      )}
      <span className="min-w-0 flex-1 truncate">{task.title}</span>
      {working ? (
        <WorkingIcon />
      ) : inserted ? (
        <span className="shrink-0 text-xs text-muted-foreground">
          <T>Added</T>
        </span>
      ) : null}
    </button>
  );
}

/** The agents by whose work they are on, and the thread of one, the usual chat with its composer. */
export function AgentChat({
  environmentId,
  node,
  steps,
  turns,
  tasks,
  folder,
  pinned,
  onPin,
  onReview,
  onExperiments,
  onPaper,
}: {
  readonly environmentId: EnvironmentId;
  readonly node: WorkflowRunNode;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly turns: ReadonlyArray<WorkflowTurn>;
  readonly tasks: ReadonlyArray<StudyTask>;
  readonly folder: string | null;
  /** The agent to stay on, or null to follow whoever works. */
  readonly pinned: string | null;
  readonly onPin: (threadId: string | null) => void;
  readonly onReview: () => void;
  readonly onExperiments: () => void;
  readonly onPaper: () => void;
}) {
  const gt = useGT();
  const stages = useStageLabels();
  const nameOf = useAgentLabel();
  const workName = useWorkName();
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({});
  const chats = chatsOf(useResearchActions(environmentId).entries[node.run.runId]);
  const found = researchTeams(steps);
  const leadNames = numbered(found.map(({ lead }) => nameOf(lead)));
  const teams = found.map((team, at) => {
    const work = workName(team.lead.role, false);
    return {
      ...team,
      name: leadNames[at] ?? "",
      tasks: tasks.filter(({ lead }) => lead === team.lead.role),
      // Under its lead, a reviewer need not repeat the lead's name.
      helperNames: numbered(
        team.helpers.map((helper) =>
          helper.review && workName(helper.role, true) === work
            ? gt({ context: "noun, a check of someone's work" })`Review`
            : nameOf(helper),
        ),
      ),
    };
  });
  // The program runs the experiments, so no agent is at work then.
  const work = workAtHand(node.run, steps, workflowRunState(node).tone === "working");
  const experiment = work?.role.startsWith("run/") && !work.review ? work : null;
  // Nobody works on a study that ended, so what goes on there is with its Orchestrator.
  const following = node.run.endedAt === null ? agentToFollow(steps) : (chats[0] ?? ASK);
  const open = teams.length === 0 ? null : (pinned ?? following);
  const shown = teams
    .flatMap(({ lead, helpers }) => [lead, ...helpers])
    .find(({ threadId }) => threadId === open);
  // A chat, or a new agent that the Orchestrator put to work.
  const other =
    open !== null &&
    shown === undefined &&
    (chats.includes(open) || tasks.some(({ threadId }) => threadId === open))
      ? open
      : null;
  const openChatMenu = useChatMenu(environmentId, node.run.runId, (threadId) => {
    if (pinned === threadId) onPin(null);
  });
  // Picking the agent that is followed anyway goes back to following.
  const pick = (threadId: string) => onPin(threadId === following ? null : threadId);
  const row = (agent: ResearchAgent, name: string, working: boolean) => (
    <button
      type="button"
      aria-current={agent === shown ? "true" : undefined}
      className={cn(rowClass(agent === shown), working && "font-medium text-info-foreground")}
      onClick={() => pick(agent.threadId)}
    >
      <AgentIcon
        environmentId={environmentId}
        instanceId={
          turns.findLast(({ threadId }) => threadId === agent.threadId)?.instanceId ?? null
        }
      />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {working ? <WorkingIcon /> : null}
    </button>
  );
  const choices = [
    { value: ASK, label: gt`New chat with the Orchestrator` },
    ...chats.map((threadId, at) => ({
      value: threadId,
      label: gt`Orchestrator, chat ${{ number: chats.length - at }}`,
    })),
    ...teams.flatMap(({ lead, helpers, name, helperNames }) => [
      { value: lead.threadId, label: name },
      ...helpers.map((helper, at) => ({
        value: helper.threadId,
        label: `${name} › ${helperNames[at]}`,
      })),
    ]),
  ];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <StudyStatus
        environmentId={environmentId}
        node={node}
        steps={steps}
        tasks={tasks}
        onReview={onReview}
        onExperiments={onExperiments}
        onPaper={onPaper}
      />
      <div className="flex min-h-0 flex-1">
        {teams.length === 0 ? null : (
          <nav
            aria-label={gt`Agents`}
            className="hidden w-64 shrink-0 flex-col gap-3 xl:w-80 overflow-y-auto border-e p-2 md:flex"
          >
            <section aria-label={gt`Orchestrator`}>
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  aria-current={open === ASK ? "true" : undefined}
                  className={cn(rowClass(open === ASK), "font-medium text-foreground")}
                  onClick={() => pick(chats[0] ?? ASK)}
                >
                  <WaypointsIcon aria-hidden className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">
                    <T>Orchestrator</T>
                  </span>
                </button>
                {chats.length === 0 ? null : (
                  <Button
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={gt`New chat`}
                    onClick={() => pick(ASK)}
                  >
                    <PlusIcon />
                  </Button>
                )}
              </div>
              {chats.length === 0 ? null : (
                <ul className="flex flex-col">
                  {chats.map((threadId, at) => (
                    <Branch key={threadId} last={at === chats.length - 1}>
                      <ChatRow
                        environmentId={environmentId}
                        threadId={threadId}
                        shown={open === threadId}
                        onPick={() => pick(threadId)}
                        onMenu={(...chat) => void openChatMenu(...chat)}
                      />
                    </Branch>
                  ))}
                </ul>
              )}
            </section>
            {RESEARCH_STAGES.map((stage) => {
              const group = teams.filter((team) => team.stage === stage);
              const running = stage === "experiments" ? experiment : null;
              if (group.length === 0 && running === null) return null;
              return (
                <section key={stage} aria-label={stages[stage]}>
                  <h2 className="px-2 pb-1 text-xs text-muted-foreground">{stages[stage]}</h2>
                  <ul className="flex flex-col gap-0.5">
                    {group.map(({ lead, helpers, name, helperNames, tasks: added }) => {
                      const members = [lead, ...helpers];
                      const expanded =
                        toggled[lead.threadId] ??
                        (members.some((agent) => agent === shown || agent.working) ||
                          added.some(
                            ({ threadId, endedAt }) =>
                              endedAt === null || (threadId !== null && threadId === other),
                          ));
                      const below = helpers.length + added.length;
                      return (
                        <li key={lead.threadId}>
                          <div className="flex items-center gap-0.5">
                            {/* A reviewer at work is not hidden by closing its group. */}
                            {row(
                              lead,
                              name,
                              members.some(
                                (agent) => agent.working && (agent === lead || !expanded),
                              ),
                            )}
                            {below === 0 ? null : (
                              <Button
                                variant="ghost-muted"
                                size="xs"
                                aria-expanded={expanded}
                                aria-label={gt`Reviews and changes: ${{ work: name }}`}
                                onClick={() =>
                                  setToggled({ ...toggled, [lead.threadId]: !expanded })
                                }
                              >
                                <span className="tabular-nums">{below}</span>
                                <ChevronRightIcon className={cn(expanded && "rotate-90")} />
                              </Button>
                            )}
                          </div>
                          {expanded && below > 0 ? (
                            <ul className="flex flex-col">
                              {helpers.map((helper, at) => (
                                <Branch key={helper.threadId} last={at === below - 1}>
                                  {row(helper, helperNames[at] ?? "", helper.working)}
                                </Branch>
                              ))}
                              {added.map((task, at) => (
                                <Branch key={task.id} last={helpers.length + at === below - 1}>
                                  <TaskRow
                                    environmentId={environmentId}
                                    task={task}
                                    shown={task.threadId !== null && task.threadId === other}
                                    onPick={() => pick(task.threadId ?? lead.threadId)}
                                  />
                                </Branch>
                              ))}
                            </ul>
                          ) : null}
                        </li>
                      );
                    })}
                    {running === null ? null : (
                      <li className="flex">
                        <button
                          type="button"
                          className={cn(rowClass(false), "font-medium text-info-foreground")}
                          onClick={onExperiments}
                        >
                          <WorkingIcon />
                          <span className="min-w-0 flex-1 truncate">{nameOf(running)}</span>
                          <span className="shrink-0 text-xs">
                            <Elapsed environmentId={environmentId} since={running.since} />
                          </span>
                        </button>
                      </li>
                    )}
                  </ul>
                </section>
              );
            })}
          </nav>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {open === null ? null : (
            <div className="border-b px-3 py-2 md:hidden">
              <Select
                value={open}
                onValueChange={(threadId) => {
                  if (threadId !== null) pick(threadId);
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Agent`}>
                  <SelectValue>{choices.find(({ value }) => value === open)?.label}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {choices.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          )}
          {node.questions.length === 0 ? null : (
            <div className="max-h-2/3 shrink-0 overflow-y-auto border-b p-3">
              {node.questions.map((question) => (
                <ResearchQuestion
                  key={`${question.name}:${question.askedAt}`}
                  environmentId={environmentId}
                  folder={folder}
                  question={question}
                  onOpenThread={onPin}
                  onPaper={onPaper}
                />
              ))}
            </div>
          )}
          {open === ASK ? (
            <NewOrchestratorChat
              key={node.run.runId}
              environmentId={environmentId}
              runId={node.run.runId}
              folder={folder}
              ended={node.run.endedAt !== null}
              like={
                teams.findLast(({ lead }) => lead.environmentId === null)?.lead.threadId ?? null
              }
              onStarted={onPin}
            />
          ) : other !== null ? (
            <WorkflowThreadPane
              key={other}
              viaEnvironmentId={environmentId}
              threadRef={{ environmentId, threadId: ThreadId.make(other) }}
            />
          ) : shown === undefined ? (
            <p role="status" className="p-6 text-sm text-muted-foreground">
              {node.questions.length > 0 || node.run.status === "paused" ? null : node.run
                  .endedAt === null ? (
                <T>Reading the project folder…</T>
              ) : (
                <T>No agent worked on this research.</T>
              )}
            </p>
          ) : (
            <WorkflowThreadPane
              key={shown.threadId}
              viaEnvironmentId={environmentId}
              threadRef={{
                environmentId:
                  shown.environmentId === null
                    ? environmentId
                    : EnvironmentId.make(shown.environmentId),
                threadId: ThreadId.make(shown.threadId),
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
