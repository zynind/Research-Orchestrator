import { workflowRunState, type WorkflowRunNode } from "@t3tools/client-runtime/workflows";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowStep, WorkflowTurn } from "@t3tools/contracts/workflow";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, MessageCircleQuestionIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import WorkflowThreadPane from "../workflows/WorkflowThreadPane";
import { AgentIcon } from "./AgentIcon";
import { AskStudy } from "./AskStudy";
import { ResearchQuestion } from "./ResearchDocuments";
import {
  agentToFollow,
  experimentInText,
  readableName,
  RESEARCH_STAGES,
  researchTeams,
  stageOfStep,
  workAtHand,
  type ResearchAgent,
} from "./research.logic";
import { useStageLabels } from "./useStageLabels";
import { StudyStatus } from "./StudyStatus";
import { Elapsed, WorkingIcon } from "./Working";

/** A piece of work in words. `role` is its step without the review round; `part` names one part. */
export function useWorkName() {
  const gt = useGT();
  const stages = useStageLabels();
  return (role: string, part: boolean): string => {
    const [first = role, second] = role.split("/");
    const stage = stageOfStep(role);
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
      paper: role.endsWith("/drafts") ? gt`Comparison of the drafts` : gt`Paper`,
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

/** What `thread` in the address says while the person asks about the whole study. */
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

/** The agents by whose work they are on, and the thread of one, the usual chat with its composer. */
export function AgentChat({
  environmentId,
  node,
  steps,
  turns,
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
  const found = researchTeams(steps);
  const leadNames = numbered(found.map(({ lead }) => nameOf(lead)));
  const teams = found.map((team, at) => {
    const work = workName(team.lead.role, false);
    return {
      ...team,
      name: leadNames[at] ?? "",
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
  // Nobody works on a study that ended, so its chat is the one for questions.
  const following = node.run.endedAt === null ? agentToFollow(steps) : ASK;
  const open = teams.length === 0 ? null : (pinned ?? following);
  const shown = teams
    .flatMap(({ lead, helpers }) => [lead, ...helpers])
    .find(({ threadId }) => threadId === open);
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
    { value: ASK, label: gt`Ask about this study` },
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
            <button
              type="button"
              aria-current={open === ASK ? "true" : undefined}
              className={cn(rowClass(open === ASK), "flex-none")}
              onClick={() => pick(ASK)}
            >
              <MessageCircleQuestionIcon aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                <T>Ask about this study</T>
              </span>
            </button>
            {RESEARCH_STAGES.map((stage) => {
              const group = teams.filter((team) => team.stage === stage);
              const running = stage === "experiments" ? experiment : null;
              if (group.length === 0 && running === null) return null;
              return (
                <section key={stage} aria-label={stages[stage]}>
                  <h2 className="px-2 pb-1 text-xs text-muted-foreground">{stages[stage]}</h2>
                  <ul className="flex flex-col gap-0.5">
                    {group.map(({ lead, helpers, name, helperNames }) => {
                      const members = [lead, ...helpers];
                      const expanded =
                        toggled[lead.threadId] ??
                        members.some((agent) => agent === shown || agent.working);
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
                            {helpers.length === 0 ? null : (
                              <Button
                                variant="ghost-muted"
                                size="xs"
                                aria-expanded={expanded}
                                aria-label={gt`Who checked: ${{ work: name }}`}
                                onClick={() =>
                                  setToggled({ ...toggled, [lead.threadId]: !expanded })
                                }
                              >
                                <span className="tabular-nums">{helpers.length}</span>
                                <ChevronRightIcon className={cn(expanded && "rotate-90")} />
                              </Button>
                            )}
                          </div>
                          {expanded && helpers.length > 0 ? (
                            <ul className="flex flex-col">
                              {helpers.map((helper, at) => (
                                <li key={helper.threadId} className="relative flex ps-7">
                                  {/* The line from the lead down to this one, and on to the next. */}
                                  <span
                                    aria-hidden
                                    className="absolute start-4 top-0 h-1/2 w-2.5 rounded-es-md border-s border-b border-muted-foreground/40"
                                  />
                                  {at === helpers.length - 1 ? null : (
                                    <span
                                      aria-hidden
                                      className="absolute inset-y-0 start-4 border-s border-muted-foreground/40"
                                    />
                                  )}
                                  {row(helper, helperNames[at] ?? "", helper.working)}
                                </li>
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
            <AskStudy
              key={node.run.runId}
              environmentId={environmentId}
              runId={node.run.runId}
              folder={folder}
              like={
                teams.findLast(({ lead }) => lead.environmentId === null)?.lead.threadId ?? null
              }
            />
          ) : shown === undefined ? (
            <p role="status" className="p-6 text-sm text-muted-foreground">
              {node.run.endedAt === null ? (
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
