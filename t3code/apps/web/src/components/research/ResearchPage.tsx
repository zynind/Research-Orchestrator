import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { WorkflowRunNode } from "@t3tools/client-runtime/workflows";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowStep } from "@t3tools/contracts/workflow";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, EllipsisIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";

import { useAssetUrlState } from "../../assets/assetUrls";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useQuietThreadShellSelector } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SidebarInset } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { WorkflowRunFeed } from "../workflows/WorkflowRunFeed";
import { WorkflowsEmpty } from "../workflows/WorkflowsEmpty";
import { useWorkflowsStarting } from "../workflows/useWorkflowEnvironmentIds";
import { ActivityTable } from "./ActivityTable";
import { AgentChat } from "./AgentChat";
import { Experiments } from "./Experiments";
import { NewResearch } from "./NewResearch";
import { ResearchDocuments, ResearchQuestion } from "./ResearchDocuments";
import { researchExperiments, researchFolder, researchStages } from "./research.logic";
import { RenameInput } from "./RenameInput";
import { useResearchActions } from "./useResearchActions";
import { useStageLabels } from "./useStageLabels";
import { useStudyTasks } from "./useStudyTasks";
import { useResearchEnvironmentId, useResearchRuns } from "./useResearchRuns";

const BrowserDocumentFrame = lazy(() =>
  import("../files/BrowserDocumentFrame").then((module) => ({
    default: module.BrowserDocumentFrame,
  })),
);

type Tab = "chat" | "progress" | "experiments" | "paper" | "documents";

export interface ResearchSearch {
  readonly run?: string | undefined;
  readonly tab?: Exclude<Tab, "chat"> | undefined;
  /** The agent whose thread the chat stays on; without one it follows whoever works. */
  readonly thread?: string | undefined;
}

function Note({ children }: { readonly children: ReactNode }) {
  return (
    <p role="status" className="p-5 text-sm text-muted-foreground">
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
    body = <Note>{starting ? <T>Loading research…</T> : <T>Not connected to the server.</T>}</Note>;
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
        <NewResearch environmentId={environmentId} onStarted={(run) => go({ run })} />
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

const turnOf = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : `${shell.latestRun?.runId}:${shell.latestRun?.status}`;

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
  const turns = detail.data?.turns ?? [];
  const folder = researchFolder(detail.data?.run ?? node.run, steps);
  const tab: Tab = search.tab ?? "chat";
  const tasks = useStudyTasks(environmentId, runId, folder);
  // Another model takes over within a step, which changes the thread and not the run.
  const working = steps.findLast(
    ({ kind, status, environmentId: elsewhere }) =>
      kind === "agent" && status === "running" && elsewhere === null,
  );
  const turn = useQuietThreadShellSelector(
    working?.threadId == null ? null : { environmentId, threadId: ThreadId.make(working.threadId) },
    turnOf,
  );
  const { refresh } = detail;
  const readTurn = useRef(turn);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the run again when the server reports another turn, which does not change the run
  useEffect(() => {
    if (readTurn.current === turn) return;
    readTurn.current = turn;
    refresh();
  }, [turn, refresh]);
  // What a person asks of an agent after the study does not change the run.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the run again when its progress is opened
  useEffect(() => {
    if (tab === "progress") refresh();
  }, [tab, refresh]);
  const { entries, markSeen } = useResearchActions(environmentId);
  const leave = useRef<(left: string) => void>(() => undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps what leaving the study needs, as its clean-up runs with the values of the last render
  useEffect(() => {
    leave.current = (left) => {
      if (left === runId && entries[runId]?.seenAt !== "") markSeen(node);
    };
  });
  // What the study did while it was open was in view, however the person leaves it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notes on the server that the study was seen when its page closes
  useEffect(() => () => leave.current(runId), [runId]);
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
          <Toggle value="documents">
            <T context="the notes, plan and other texts of a study">Documents</T>
          </Toggle>
        </ToggleGroup>
      </div>
      {tab === "chat" ? (
        <AgentChat
          environmentId={environmentId}
          node={node}
          steps={steps}
          turns={turns}
          tasks={tasks}
          folder={folder}
          pinned={search.thread ?? null}
          onPin={(thread) => go({ run: runId, ...(thread === null ? {} : { thread }) })}
          onReview={() => show("progress")}
          onExperiments={() => show("experiments")}
          onPaper={() => show("paper")}
        />
      ) : tab === "paper" ? (
        <Paper environmentId={environmentId} folder={folder} revision={node.run.updatedAt} />
      ) : (
        <div className="@container/feed min-h-0 flex-1 overflow-y-auto">
          {tab === "progress" ? (
            <div className="flex max-w-5xl flex-col">
              {node.questions.length === 0 ? null : (
                <div className="px-5 pt-5">
                  {node.questions.map((question) => (
                    <ResearchQuestion
                      key={`${question.name}:${question.askedAt}`}
                      environmentId={environmentId}
                      folder={folder}
                      question={question}
                      onOpenThread={(thread) => go({ run: runId, thread })}
                      onPaper={() => show("paper")}
                    />
                  ))}
                </div>
              )}
              <ActivityTable
                environmentId={environmentId}
                steps={steps}
                turns={turns}
                tasks={tasks}
                endedAt={node.run.endedAt}
                loading={detail.data === null && detail.error === null}
                onOpenThread={(thread) => go({ run: runId, thread })}
              />
              {/* A paused run says why, and is resumed, in its steps, so they come first. */}
              <div className={node.run.status === "paused" ? "-order-1 border-b" : "border-t"}>
                <Collapsible
                  key={node.run.status === "paused" ? "paused" : "running"}
                  defaultOpen={node.run.status === "paused"}
                >
                  <CollapsibleTrigger className="group flex w-full items-center gap-1 px-5 py-3 text-start text-sm text-muted-foreground hover:text-foreground">
                    <ChevronRightIcon
                      aria-hidden
                      className="size-4 group-data-panel-open:rotate-90"
                    />
                    <T>Technical details of every step</T>
                  </CollapsibleTrigger>
                  <CollapsiblePanel>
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
                        if (reference.url !== null)
                          window.open(reference.url, "_blank", "noopener");
                      }}
                    />
                  </CollapsiblePanel>
                </Collapsible>
              </div>
            </div>
          ) : tab === "experiments" ? (
            <Experiments
              environmentId={environmentId}
              folder={folder}
              experiments={researchExperiments(steps, node.run.endedAt)}
            />
          ) : (
            <ResearchDocuments environmentId={environmentId} folder={folder} steps={steps} />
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
          <span className={cn(state !== "current" && "max-sm:sr-only")}>{labels[stage]}</span>
        </li>
      ))}
    </ol>
  );
}

const PAPER_CHECK_MS = 4_000;

/** Tells one version of a served file from another, without downloading it. */
async function fileVersion(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, { cache: "no-store" });
    await response.body?.cancel();
    const { headers } = response;
    return response.ok
      ? [headers.get("etag"), headers.get("last-modified"), headers.get("content-length")].join()
      : null;
  } catch {
    // A build writes the file just now, or the app is being restarted.
    return null;
  }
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
  // Any agent can build the paper again, also after the study. A new version gets a new address.
  const [version, setVersion] = useState(() => `opened ${Date.now()}`);
  const current = `${revision}/${version}`;
  const asset = useAssetUrlState(
    environmentId,
    folder === null ? null : { _tag: "draft-workspace-file", cwd: folder, path: "paper/main.pdf" },
    current,
  );
  const url = asset._tag === "Success" ? asset.url : null;
  const missing = asset._tag !== "Success" && asset._tag !== "Loading";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the PDF that is shown, as the server does not tell when a file changes
  useEffect(() => {
    if (url === null) {
      if (!missing) return;
      // The first paper appears by itself too.
      const timer = setInterval(() => {
        if (document.visibilityState === "visible") setVersion(`missing ${Date.now()}`);
      }, PAPER_CHECK_MS);
      return () => clearInterval(timer);
    }
    let shown: string | null = null;
    let left = false;
    const look = async () => {
      if (document.visibilityState !== "visible") return;
      const found = await fileVersion(url);
      if (left || found === null) return;
      if (shown !== null && shown !== found) setVersion(found);
      shown ??= found;
    };
    void look();
    const timer = setInterval(() => void look(), PAPER_CHECK_MS);
    return () => {
      left = true;
      clearInterval(timer);
    };
  }, [url, missing]);
  if (asset._tag === "Success") {
    return (
      <Suspense fallback={<Note>{gt`Loading the paper…`}</Note>}>
        <BrowserDocumentFrame
          pdf
          src={asset.url}
          title={gt`Paper`}
          documentId={`research:${folder}`}
          documentKey={`research:${folder}:${current}`}
        />
      </Suspense>
    );
  }
  return (
    <Note>
      {asset._tag === "Loading" && folder !== null && !version.startsWith("missing") ? (
        <T>Loading the paper…</T>
      ) : (
        <T>No paper yet.</T>
      )}
    </Note>
  );
}
