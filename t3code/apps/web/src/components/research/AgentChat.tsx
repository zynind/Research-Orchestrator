import type { WorkflowRunNode } from "@t3tools/client-runtime/workflows";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowStep, WorkflowTurn } from "@t3tools/contracts/workflow";
import { T, useGT } from "gt-react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import WorkflowThreadPane from "../workflows/WorkflowThreadPane";
import { AgentIcon } from "./AgentIcon";
import { ResearchQuestion } from "./ResearchDocuments";
import {
  agentToFollow,
  experimentInText,
  readableName,
  researchAgents,
  researchExperiments,
  stageOfStep,
  type ResearchAgent,
} from "./research.logic";
import { useStageLabels } from "./useStageLabels";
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

/** The agents' own threads, each the usual chat with its composer. */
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
  const nameOf = useAgentLabel();
  const agents = researchAgents(steps);
  const names = agents.map(nameOf);
  // Several rounds of one kind of work are told apart by their number.
  const label = (agent: ResearchAgent) => {
    const at = agents.indexOf(agent);
    const name = names[at] ?? "";
    return names.filter((other) => other === name).length < 2
      ? name
      : `${name} ${names.slice(0, at + 1).filter((other) => other === name).length}`;
  };
  const following = agentToFollow(steps);
  const experiment =
    node.run.status === "waiting"
      ? researchExperiments(steps).find(({ state }) => state === "running")
      : undefined;
  const shown = agents.find(({ threadId }) => threadId === (pinned ?? following));
  // Picking the agent that is followed anyway goes back to following.
  const pick = (threadId: string) => onPin(threadId === following ? null : threadId);
  return (
    <div className="flex min-h-0 flex-1">
      {agents.length === 0 ? null : (
        <ol
          aria-label={gt`Agents`}
          className="hidden w-64 shrink-0 flex-col gap-0.5 overflow-y-auto border-e p-2 md:flex"
        >
          {agents.map((agent) => (
            <li key={agent.threadId}>
              <button
                type="button"
                aria-current={agent === shown ? "true" : undefined}
                className={cn(
                  "flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  agent === shown ? "bg-accent font-medium" : "text-muted-foreground",
                )}
                onClick={() => pick(agent.threadId)}
              >
                <AgentIcon
                  environmentId={environmentId}
                  instanceId={
                    turns.findLast(({ threadId }) => threadId === agent.threadId)?.instanceId ??
                    null
                  }
                />
                <span className="min-w-0 flex-1 truncate">{label(agent)}</span>
                {agent.working ? (
                  <span className="shrink-0 text-xs text-info-foreground">
                    <T>Working</T>
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ol>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {shown === undefined ? null : (
          <div className="border-b px-3 py-2 md:hidden">
            <Select
              value={shown.threadId}
              onValueChange={(threadId) => {
                if (threadId !== null) pick(threadId);
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Agent`}>
                <SelectValue>{label(shown)}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {agents.map((agent) => (
                  <SelectItem key={agent.threadId} value={agent.threadId}>
                    {label(agent)}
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
        {experiment === undefined ? null : (
          <div role="status" className="flex items-center gap-2 border-b px-4 py-2 text-sm">
            <WorkingIcon />
            <span className="min-w-0 truncate">
              {gt`Running experiment ${{ id: experimentInText(experiment.id) }}`}
            </span>
            {experiment.startedAt === null ? null : (
              <span className="me-auto shrink-0 text-xs text-muted-foreground">
                <Elapsed environmentId={environmentId} since={experiment.startedAt} />
              </span>
            )}
            <Button size="sm" variant="outline" onClick={onExperiments}>
              <T>View</T>
            </Button>
          </div>
        )}
        {node.run.status === "paused" ? (
          <div className="flex items-center justify-between gap-3 border-b bg-warning/8 px-4 py-2 text-sm">
            <T>The research is paused.</T>
            <Button size="sm" onClick={onReview}>
              <T>Review</T>
            </Button>
          </div>
        ) : null}
        {shown === undefined ? (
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
  );
}
