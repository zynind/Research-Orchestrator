import {
  findProjectByPath,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import {
  workflowRunNow,
  workflowRunState,
  type WorkflowRunNode,
} from "@t3tools/client-runtime/workflows";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { PinIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ProjectFavicon } from "../ProjectFavicon";
import { WORKFLOW_TONE_TEXT } from "../workflows/WorkflowRunProgress";
import { useAgentLabel } from "./AgentChat";
import { AgentIcon } from "./AgentIcon";
import { addedWork, researchFolder, workAtHand } from "./research.logic";

import { useStudyTasks } from "./useStudyTasks";
import { Elapsed, WorkingIcon } from "./Working";

/** A study in the list: its folder and state, its title, and what is being done now. */
export function RunCard({
  environmentId,
  node,
  title,
  pinned,
  unread,
}: {
  readonly environmentId: EnvironmentId;
  readonly node: WorkflowRunNode;
  readonly title: string;
  readonly pinned: boolean;
  readonly unread: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const nameOf = useAgentLabel();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const detail = useEnvironmentQuery(
    serverEnvironment.workflowRun({ environmentId, input: { runId: node.run.runId } }),
  );
  const steps = detail.data?.steps ?? [];
  const folder = researchFolder(detail.data?.run ?? node.run, steps);
  const project = folder === null ? undefined : findProjectByPath(projects, folder);
  const state = workflowRunState(node, m);
  const work = workAtHand(node.run, steps, state.tone === "working");
  const tasks = useStudyTasks(environmentId, node.run.runId, folder);
  const added = node.run.endedAt === null ? null : addedWork(tasks);
  const since = work?.since ?? added?.startedAt;
  const agent = steps.findLast(({ kind, status }) => kind === "agent" && status === "running");
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
      <span className="flex h-5 min-w-0 items-center gap-1.5 text-xs font-normal">
        {project === undefined ? null : (
          <ProjectFavicon project={project} className="size-4 shrink-0" />
        )}
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {project?.title ?? (folder === null ? "" : inferProjectTitleFromPath(folder))}
        </span>
        {pinned ? (
          <PinIcon aria-label={gt`Pinned`} className="size-3 shrink-0 text-muted-foreground" />
        ) : null}
        {unread ? (
          <span
            role="img"
            aria-label={gt({ context: "research with news" })`Unread`}
            className="size-2 shrink-0 rounded-full bg-primary"
          />
        ) : null}
        {since === undefined ? (
          <span className={cn("shrink-0", WORKFLOW_TONE_TEXT[state.tone])}>{state.word}</span>
        ) : (
          <span className="flex shrink-0 items-center gap-1 font-medium text-info-foreground">
            <WorkingIcon />
            <T>Working</T>
            <Elapsed environmentId={environmentId} since={since} />
          </span>
        )}
      </span>
      <span
        dir="auto"
        className={cn("truncate text-sm text-foreground", unread && "font-semibold")}
      >
        {title}
      </span>
      <span className="flex h-5 min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {work !== null
            ? nameOf(work)
            : added !== null
              ? added.title
              : node.run.status === "completed" && node.run.endedAt !== null
                ? new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
                    new Date(node.run.endedAt),
                  )
                : workflowRunNow(node, m)}
        </span>
        {work === null || agent === undefined ? null : (
          <AgentIcon
            environmentId={environmentId}
            instanceId={
              detail.data?.turns?.findLast(({ threadId }) => threadId === agent.threadId)
                ?.instanceId ?? null
            }
          />
        )}
      </span>
    </span>
  );
}
