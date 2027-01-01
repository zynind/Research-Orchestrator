import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowStep, WorkflowTurn } from "@t3tools/contracts/workflow";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { Fragment, type ReactNode } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatShortTimestamp, formatUpcomingTimestamp } from "../../timestampFormat";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useAgentLabel, useWorkName } from "./AgentChat";
import { AgentIcon, agentName, useAgentProviders } from "./AgentIcon";
import { useStageLabels } from "./useStageLabels";
import {
  agentWork,
  experimentInText,
  modelLabel,
  researchActivity,
  type Activity,
  type ActivityWork,
  type StudyTask,
  withTasks,
} from "./research.logic";

function WithTooltip({
  label,
  children,
}: {
  readonly label: string | null;
  readonly children: ReactNode;
}) {
  const row = <span className="flex items-center gap-2">{children}</span>;
  return label === null ? (
    row
  ) : (
    <Tooltip>
      <TooltipTrigger render={row} />
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

/** What an agent step does, in words. */
function useAgentActivity() {
  const gt = useGT();
  const nameOf = useWorkName();
  const works: Record<string, string> = {
    assess: gt`Read the research plan and inspect the project`,
    design: gt`Design the experiments`,
    "implement/data": gt`Write the code: data and preprocessing`,
    "implement/methods": gt`Write the code: models and methods`,
    "implement/pipeline": gt`Write the code: training and evaluation`,
    analyst: gt`Read the plan and the results`,
    "analyze/pilot": gt`Analyze the pilot results`,
    "further-analyses": gt`Propose further analyses of the finished runs`,
    "final-analysis": gt`Write the final analysis`,
    literature: gt`Search and read the literature`,
    "paper-plan": gt`Find the story of the paper and plan it`,
    paper: gt`Write the paper`,
  };
  const sides: Record<string, string> = {
    evidence: gt`evidence`,
    visuals: gt`figures and layout`,
    story: gt`story`,
  };
  const again: Record<string, string> = {
    assess: gt`Evaluate the research plan again`,
    design: gt`Revise the design as you asked`,
    "paper-plan": gt`Revise the plan of the paper as you asked`,
    paper: gt`Revise the paper as you asked`,
  };
  return (step: string): string => {
    const { type, of } = agentWork(step);
    const work = nameOf(of, true);
    switch (type) {
      case "repair":
        return gt`Find out why experiment ${{ id: experimentInText(of) }} failed and repair it`;
      case "colab":
        return gt`Run experiment ${{ id: experimentInText(of) }} in Google Colab`;
      case "critic":
        return gt`Criticize the paper: ${{ side: sides[of] ?? of }}`;
      case "answer":
        return gt`Test the criticism of the others: ${{ side: sides[of] ?? of }}`;
      case "check":
        return gt`Check the corrected paper: ${{ side: sides[of] ?? of }}`;
      case "compare":
        return gt`Check which results the code changes affect`;
      case "review":
        return gt`Review: ${{ work }}`;
      case "drafts":
        return gt`Compare the paper with the draft before its review`;
      case "restore":
        return gt`Bring back what the revision of the paper lost`;
      case "fix":
        return gt`Fix the problems found: ${{ work }}`;
      case "again":
        return again[of] ?? nameOf(of, false);
      case "work":
        return (
          works[of] ??
          (of.startsWith("analyze/")
            ? gt`Analyze the results`
            : of.startsWith("explore/")
              ? gt`Propose and implement an idea for a better method`
              : nameOf(of, false))
        );
    }
  };
}

function useWorkText(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const agentActivity = useAgentActivity();
  const nameOf = useAgentLabel();
  const timestampFormat = useEnvironmentSettings(
    environmentId,
    (settings) => settings.timestampFormat,
  );
  const agentText = (work: Extract<ActivityWork, { step: string }>) =>
    work.ownWork
      ? gt`${{ work: agentActivity(work.step) }} (its own work: no other agent was available)`
      : agentActivity(work.step);
  return ({ work }: Activity): string => {
    switch (work.type) {
      case "agent":
        return agentText(work);
      case "tookOver":
        return gt`Take over the unfinished task: ${{ work: agentText(work) }}`;
      case "limit":
        return work.resumesAt === null
          ? gt`Usage limit reached`
          : gt`Usage limit reached. The work goes on by itself at ${{
              time: formatUpcomingTimestamp(
                work.resumesAt,
                timestampFormat,
                Date.now(),
                undefined,
                m,
              ),
            }}`;
      case "read":
        return gt`Read the project folder`;
      case "machine":
        return gt`The remote machine cannot run experiments yet`;
      case "experiment": {
        const name =
          work.attempt === 1
            ? gt`Run experiment ${{ id: experimentInText(work.id) }}`
            : gt`Run experiment ${{ id: experimentInText(work.id) }}, attempt ${{ attempt: work.attempt }}`;
        return work.state === "failed"
          ? gt`${{ name }}: failed`
          : work.state === "lost"
            ? gt`${{ name }}: interrupted, continues from its last checkpoint`
            : name;
      }
      case "check": {
        const name = {
          claims: gt`Check the numbers in the paper against the results`,
          citations: gt`Check that every citation exists`,
          compile: gt`Build the paper`,
        }[work.what];
        return work.problems === 0 ? name : gt`${{ name }}: ${{ problems: work.problems }} to fix`;
      }
      case "ask":
        return gt`Request your decision`;
      case "asked":
        return gt`What you asked in the chat: ${{ work: nameOf(work) }}`;
      case "task":
        return work.inserted ? gt`Added: ${{ title: work.title }}` : work.title;
      case "answer":
        return work.reason === "" ? work.choice : `${work.choice}: ${work.reason}`;
    }
  };
}

/** What happened in a study: when, who, and what. */
export function ActivityTable({
  environmentId,
  steps,
  turns,
  tasks,
  endedAt,
  loading,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly turns: ReadonlyArray<WorkflowTurn>;
  /** What the Orchestrator added. */
  readonly tasks: ReadonlyArray<StudyTask>;
  readonly endedAt: string | null;
  readonly loading: boolean;
  readonly onOpenThread: (threadId: string) => void;
}) {
  const gt = useGT();
  const textOf = useWorkText(environmentId);
  const providers = useAgentProviders(environmentId);
  const timestampFormat = useEnvironmentSettings(
    environmentId,
    (settings) => settings.timestampFormat,
  );
  const dayFormat = new Intl.DateTimeFormat(useLocale(), {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const stages = useStageLabels();
  const rows = withTasks(researchActivity(steps, turns, endedAt), tasks);
  if (rows.length === 0) {
    return (
      <p role="status" className="p-6 text-sm text-muted-foreground">
        {loading ? <T>Loading the activity…</T> : <T>Nothing has happened yet.</T>}
      </p>
    );
  }
  const who = ({ by }: Activity): string => {
    if (by === "python") return "Python";
    if (by === "coordinator") return gt`Coordinator`;
    if (by === "orchestrator") return gt`Orchestrator`;
    if (by === "person") return gt({ context: "the person using the app" })`You`;
    const provider = providers.find(({ instanceId }) => instanceId === by.instanceId);
    return provider === undefined ? (by.instanceId ?? gt`Agent`) : agentName(provider);
  };
  const modelOf = ({ by }: Activity) =>
    typeof by === "string" || by.instanceId === null || by.model === null
      ? null
      : modelLabel(
          {
            instanceId: by.instanceId as (typeof providers)[number]["instanceId"],
            model: by.model,
          },
          providers,
        );
  const dayOf = ({ at }: Activity) => dayFormat.format(new Date(at));
  const severalDays = new Set(rows.map(dayOf)).size > 1;
  return (
    <div className="px-3 py-3">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-24">{gt`Time`}</TableHead>
            <TableHead className="w-44">{gt`Agent`}</TableHead>
            <TableHead>{gt`Activity`}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, index) => {
            const before = rows[index - 1];
            const running = row.endedAt === null;
            const { threadId } = row;
            const limited = row.work.type === "limit";
            const bad =
              limited ||
              row.failed ||
              row.work.type === "machine" ||
              (row.work.type === "check" && row.work.problems > 0);
            const text = textOf(row);
            return (
              <Fragment key={row.key}>
                {severalDays && (before === undefined || dayOf(before) !== dayOf(row)) ? (
                  <TableRow>
                    <TableCell colSpan={3}>
                      <div className="pt-2 text-xs text-muted-foreground">{dayOf(row)}</div>
                    </TableCell>
                  </TableRow>
                ) : null}
                {before?.stage !== row.stage ? (
                  <TableRow>
                    <TableHead scope="rowgroup" colSpan={3}>
                      <div className="pt-4 text-sm font-semibold text-foreground">
                        {stages[row.stage]}
                      </div>
                    </TableHead>
                  </TableRow>
                ) : null}
                <TableRow>
                  <TableCell className="align-top">
                    <time dateTime={row.at} className="text-muted-foreground tabular-nums">
                      {formatShortTimestamp(row.at, timestampFormat)}
                    </time>
                  </TableCell>
                  <TableCell className="align-top">
                    <WithTooltip label={modelOf(row)}>
                      {typeof row.by === "string" ? null : (
                        <AgentIcon environmentId={environmentId} instanceId={row.by.instanceId} />
                      )}
                      {who(row)}
                    </WithTooltip>
                  </TableCell>
                  <TableCell className="min-w-64 align-top whitespace-normal">
                    <span className={cn(bad && "text-destructive-foreground")}>
                      {threadId === null ? (
                        text
                      ) : (
                        <button
                          type="button"
                          className="cursor-pointer text-start underline-offset-2 hover:underline"
                          onClick={() => onOpenThread(threadId)}
                        >
                          {text}
                        </button>
                      )}
                    </span>
                    {running ? (
                      <span className="ms-2 text-xs text-info-foreground">
                        {row.work.type === "ask" ? <T>Waiting for you</T> : <T>Working</T>}
                      </span>
                    ) : null}
                  </TableCell>
                </TableRow>
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
