import { workflowRunState, type WorkflowRunNode } from "@t3tools/client-runtime/workflows";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowStep } from "@t3tools/contracts/workflow";
import { T, useGT, useMessages } from "gt-react";
import { CircleCheckIcon, CircleHelpIcon, CirclePauseIcon, CircleStopIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { formatShortTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { useAgentLabel } from "./AgentChat";
import { addedWork, workAtHand, type StudyTask } from "./research.logic";
import { Elapsed, WorkingIcon } from "./Working";

/** Whether the study is done, at work, or waiting for the person, and what they can do now. */
export function StudyStatus({
  environmentId,
  node,
  steps,
  tasks,
  onReview,
  onExperiments,
  onPaper,
}: {
  readonly environmentId: EnvironmentId;
  readonly node: WorkflowRunNode;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly tasks: ReadonlyArray<StudyTask>;
  readonly onReview: () => void;
  readonly onExperiments: () => void;
  readonly onPaper: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const nameOf = useAgentLabel();
  const timestampFormat = useEnvironmentSettings(
    environmentId,
    (settings) => settings.timestampFormat,
  );
  const { status, resumesAt } = node.run;
  const state = workflowRunState(node, m);
  const work = workAtHand(node.run, steps, state.tone === "working");
  const row = (icon: ReactNode, text: string, action: ReactNode = null) => (
    <div className="flex min-h-12 shrink-0 items-center gap-2 border-b px-5 py-2 text-sm">
      <span role="status" className="flex min-w-0 items-center gap-2">
        {icon}
        <span className="min-w-0 truncate font-medium">{text}</span>
      </span>
      {action}
    </div>
  );
  if (node.questions.length > 0) {
    return row(
      <CircleHelpIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />,
      gt`The research waits for your decision`,
    );
  }
  if (status === "paused") {
    return row(
      <CirclePauseIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />,
      resumesAt === null
        ? gt`The research is paused`
        : gt`Something failed. The research tries again by itself at ${{
            time: formatShortTimestamp(resumesAt, timestampFormat),
          }}`,
      <Button size="sm" className="ms-auto" onClick={onReview}>
        <T>Review</T>
      </Button>,
    );
  }
  const openPaper = (
    <Button size="sm" className="ms-auto" onClick={onPaper}>
      <T>Open paper</T>
    </Button>
  );
  const added = node.run.endedAt === null ? null : addedWork(tasks);
  if (added !== null) {
    return row(
      <WorkingIcon />,
      gt`Working on: ${{ work: added.title }}`,
      <>
        <span className="shrink-0 text-xs text-muted-foreground">
          <Elapsed environmentId={environmentId} since={added.startedAt} />
        </span>
        {status === "completed" ? openPaper : null}
      </>,
    );
  }
  if (status === "completed") {
    return row(
      <CircleCheckIcon aria-hidden className="size-4 shrink-0 text-success-foreground" />,
      gt`The research is finished`,
      openPaper,
    );
  }
  if (node.run.endedAt !== null) {
    return row(
      <CircleStopIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />,
      status === "cancelled" ? gt`The research was cancelled` : gt`The research has stopped`,
    );
  }
  if (work === null) return row(<WorkingIcon />, state.word);
  return row(
    <WorkingIcon />,
    gt`Working on: ${{ work: nameOf(work) }}`,
    <>
      <span className="shrink-0 text-xs text-muted-foreground">
        <Elapsed environmentId={environmentId} since={work.since} />
      </span>
      {work.role.startsWith("run/") ? (
        <Button size="sm" variant="outline" className="ms-auto" onClick={onExperiments}>
          <T>View</T>
        </Button>
      ) : null}
    </>,
  );
}
