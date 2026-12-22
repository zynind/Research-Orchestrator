import type { WorkflowRunNode } from "@t3tools/client-runtime/workflows";
import { type EnvironmentId, type WorkflowStep } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, EllipsisIcon } from "lucide-react";
import { lazy, Suspense, useState, type ReactNode } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { WorkflowRunFeed } from "../workflows/WorkflowRunFeed";
import { WorkflowsEmpty } from "../workflows/WorkflowsEmpty";
import { useWorkflowsStarting } from "../workflows/useWorkflowEnvironmentIds";
import { AgentChat } from "./AgentChat";
import { NewResearch } from "./NewResearch";
import {
  researchExperiments,
  researchFolder,
  researchStages,
  type ResearchExperiment,
} from "./research.logic";
import { RenameInput } from "./RenameInput";
import { useResearchActions } from "./useResearchActions";
import { useStageLabels } from "./useStageLabels";
import { useResearchEnvironmentId, useResearchRuns } from "./useResearchRuns";

const BrowserDocumentFrame = lazy(() =>
  import("../files/BrowserDocumentFrame").then((module) => ({
    default: module.BrowserDocumentFrame,
  })),
);

type Tab = "chat" | "progress" | "experiments" | "paper" | "memory";

export interface ResearchSearch {
  readonly run?: string | undefined;
  /** The folder the form for a new research starts with. */
  readonly folder?: string | undefined;
  readonly tab?: Exclude<Tab, "chat"> | undefined;
  /** The agent whose thread the chat stays on; without one it follows whoever works. */
  readonly thread?: string | undefined;
}

function Note({ children }: { readonly children: ReactNode }) {
  return (
    <p role="status" className="p-6 text-sm text-muted-foreground">
      {children}
    </p>
  );
}

export function ResearchPage() {
  const gt = useGT();
  const navigate = useNavigate();
  const search = useSearch({ from: "/_chat/research" });
  const environmentId = useResearchEnvironmentId();
  const starting = useWorkflowsStarting(null);
  const { nodes, loading, error, installed } = useResearchRuns(environmentId);
  const node = nodes.find(({ run }) => run.runId === search.run);
  const go = (next: ResearchSearch) => void navigate({ to: "/research", search: next });

  let body: ReactNode;
  if (environmentId === null) {
    body = (
      <Note>{starting ? <T>Loading research…</T> : <T>Not connected to a T3 Code server.</T>}</Note>
    );
  } else if (error !== null && nodes.length === 0) {
    body = <Note>{error}</Note>;
  } else if (loading) {
    body = (
      <Note>
        <T>Loading research…</T>
      </Note>
    );
  } else if (search.run === undefined) {
    body = installed ? (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <NewResearch
          key={search.folder}
          environmentId={environmentId}
          startFolder={search.folder ?? ""}
          onStarted={(run) => go({ run })}
        />
      </div>
    ) : (
      <WorkflowsEmpty
        title={gt`The research workflow is not loaded`}
        description={
          <Link to="/workflows" search={{ definitions: true }} className="underline">
            <T>Open definitions</T>
          </Link>
        }
      />
    );
  } else if (node === undefined) {
    body = (
      <Note>
        <T>This research is no longer in the list.</T>
      </Note>
    );
  } else {
    body = <ResearchRun environmentId={environmentId} node={node} search={search} go={go} />;
  }

  return (
    <SidebarInset
      {...workspaceAreaProps("research", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} className="border-b">
        {environmentId === null || node === undefined ? (
          <h1 className="min-w-0 flex-1 truncate text-sm font-medium">
            <T>Research</T>
          </h1>
        ) : (
          <RunTitle key={node.run.runId} environmentId={environmentId} node={node} />
        )}
      </WorkspacePageHeader>
      {body}
    </SidebarInset>
  );
}

function RunTitle({
  environmentId,
  node,
}: {
  readonly environmentId: EnvironmentId;
  readonly node: WorkflowRunNode;
}) {
  const gt = useGT();
  const actions = useResearchActions(environmentId);
  const [renaming, setRenaming] = useState(false);
  const title = actions.titleOf(node);
  if (renaming) {
    return (
      <div className="w-full max-w-xl">
        <RenameInput
          title={title}
          onDone={(next) => {
            setRenaming(false);
            if (next !== null) actions.rename(node, next);
          }}
        />
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <h1 dir="auto" className="min-w-0 truncate text-sm font-medium">
        {title}
      </h1>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={gt`Research actions`}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          void actions.showMenu(
            node,
            { x: box.left, y: box.bottom },
            contextMenuSourceOf(event),
            () => setRenaming(true),
          );
        }}
      >
        <EllipsisIcon />
      </Button>
    </div>
  );
}

function ResearchRun({
  environmentId,
  node,
  search,
  go,
}: {
  readonly environmentId: EnvironmentId;
  readonly node: WorkflowRunNode;
  readonly search: ResearchSearch;
  readonly go: (next: ResearchSearch) => void;
}) {
  const gt = useGT();
  const { runId } = node.run;
  const detail = useEnvironmentQuery(
    serverEnvironment.workflowRun({ environmentId, input: { runId } }),
  );
  const steps = detail.data?.steps ?? [];
  const folder = researchFolder(detail.data?.run ?? node.run, steps);
  const tab: Tab = search.tab ?? "chat";
  const show = (next: Tab) => go({ run: runId, ...(next === "chat" ? {} : { tab: next }) });

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b px-5 py-3">
        <Stages run={node.run} steps={steps} />
        <ToggleGroup
          aria-label={gt`Research view`}
          value={[tab]}
          onValueChange={(next) => {
            const picked = next[0] as Tab | undefined;
            if (picked !== undefined) show(picked);
          }}
        >
          <Toggle value="chat">
            <T context="the agents' conversations">Chat</T>
          </Toggle>
          <Toggle value="progress">
            <T>Progress</T>
          </Toggle>
          <Toggle value="experiments">
            <T>Experiments</T>
          </Toggle>
          <Toggle value="paper">
            <T context="the research paper">Paper</T>
          </Toggle>
          <Toggle value="memory">
            <T context="the notes agents share">Memory</T>
          </Toggle>
        </ToggleGroup>
      </div>
      {tab === "chat" ? (
        <AgentChat
          environmentId={environmentId}
          node={node}
          steps={steps}
          pinned={search.thread ?? null}
          onPin={(thread) => go({ run: runId, ...(thread === null ? {} : { thread }) })}
          onReview={() => show("progress")}
          onExperiments={() => show("experiments")}
        />
      ) : tab === "paper" ? (
        <Paper environmentId={environmentId} folder={folder} revision={node.run.updatedAt} />
      ) : (
        <div className="@container/feed min-h-0 flex-1 overflow-y-auto">
          {tab === "progress" ? (
            <WorkflowRunFeed
              key={runId}
              environmentId={environmentId}
              node={node}
              parent={null}
              shownTab={null}
              embedded
              onSelect={(next) => {
                if (next !== null) go({ run: next });
              }}
              onOpenThread={(thread) => go({ run: runId, thread: thread.threadId })}
              onOpenReference={(reference) => {
                if (reference.url !== null) window.open(reference.url, "_blank", "noopener");
              }}
            />
          ) : tab === "experiments" ? (
            <Experiments experiments={researchExperiments(steps)} />
          ) : (
            <Memory
              // Each note an agent leaves reads the file again.
              key={steps.filter((step) => step.name.startsWith("memory/") && step.endedAt).length}
              environmentId={environmentId}
              folder={folder}
            />
          )}
        </div>
      )}
    </>
  );
}

function Stages({
  run,
  steps,
}: {
  readonly run: WorkflowRunNode["run"];
  readonly steps: ReadonlyArray<WorkflowStep>;
}) {
  const gt = useGT();
  const labels = useStageLabels();
  return (
    <ol aria-label={gt`Stages`} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      {researchStages(run, steps).map(({ stage, state }, index) => (
        <li
          key={stage}
          aria-current={state === "current" ? "step" : undefined}
          className={cn(
            "flex items-center gap-1.5",
            state === "current" ? "font-medium" : "text-muted-foreground",
          )}
        >
          <span
            aria-hidden
            className={cn(
              "grid size-5 place-items-center rounded-full border text-xs tabular-nums",
              state === "current" && "border-foreground bg-foreground text-background",
            )}
          >
            {state === "done" ? <CheckIcon className="size-3" /> : index + 1}
          </span>
          {labels[stage]}
        </li>
      ))}
    </ol>
  );
}

function Experiments({ experiments }: { readonly experiments: ReadonlyArray<ResearchExperiment> }) {
  const gt = useGT();
  const m = useMessages();
  const states: Record<ResearchExperiment["state"], string> = {
    planned: gt({ context: "experiment state" })`Planned`,
    running: gt({ context: "experiment state" })`Running`,
    succeeded: gt({ context: "experiment state" })`Succeeded`,
    failed: gt({ context: "experiment state" })`Failed`,
    lost: gt({ context: "experiment state" })`Interrupted`,
  };
  if (experiments.length === 0) {
    return (
      <Note>
        <T>No experiments yet.</T>
      </Note>
    );
  }
  return (
    <div className="p-5">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{gt`Experiment`}</TableHead>
            <TableHead>{gt`Status`}</TableHead>
            <TableHead>{gt`Duration`}</TableHead>
            <TableHead>{gt`Purpose`}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {experiments.map((experiment) => (
            <TableRow key={experiment.id}>
              <TableCell>
                <span className="font-mono text-xs">{experiment.id}</span>
              </TableCell>
              <TableCell>
                <span
                  className={cn(experiment.state === "failed" && "text-destructive-foreground")}
                >
                  {states[experiment.state]}
                </span>
              </TableCell>
              <TableCell>
                {experiment.startedAt === null || experiment.endedAt === null
                  ? ""
                  : formatDuration(
                      Date.parse(experiment.endedAt) - Date.parse(experiment.startedAt),
                      m,
                    )}
              </TableCell>
              <TableCell className="min-w-64 whitespace-normal">{experiment.purpose}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function Paper({
  environmentId,
  folder,
  revision,
}: {
  readonly environmentId: EnvironmentId;
  readonly folder: string | null;
  readonly revision: string;
}) {
  const gt = useGT();
  const asset = useAssetUrlState(
    environmentId,
    folder === null ? null : { _tag: "draft-workspace-file", cwd: folder, path: "paper/main.pdf" },
    revision,
  );
  if (asset._tag === "Success") {
    return (
      <Suspense fallback={<Note>{gt`Loading the paper…`}</Note>}>
        <BrowserDocumentFrame
          pdf
          src={asset.url}
          title={gt`Paper`}
          documentId={`research:${folder}`}
          documentKey={`research:${folder}:${revision}`}
        />
      </Suspense>
    );
  }
  return (
    <Note>
      {asset._tag === "Loading" && folder !== null ? (
        <T>Loading the paper…</T>
      ) : (
        <T>No paper yet.</T>
      )}
    </Note>
  );
}

function Memory({
  environmentId,
  folder,
}: {
  readonly environmentId: EnvironmentId;
  readonly folder: string | null;
}) {
  const file = useEnvironmentQuery(
    folder === null
      ? null
      : projectEnvironment.readFile({
          environmentId,
          input: { cwd: folder, relativePath: ".research/STATE.md", allowMissing: true },
        }),
  );
  if (file.error !== null) return <Note>{file.error}</Note>;
  if (file.data === null || file.data.exists === false) {
    return (
      <Note>
        {file.isPending ? <T>Loading the shared memory…</T> : <T>No shared memory yet.</T>}
      </Note>
    );
  }
  return (
    <div className="mx-auto w-full max-w-3xl p-5">
      <ChatMarkdown
        text={file.data.contents}
        cwd={folder ?? undefined}
        environmentId={environmentId}
      />
    </div>
  );
}
