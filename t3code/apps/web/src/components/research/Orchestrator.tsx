import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { autoRouteChain, pickRoute, withWorkflowRoute } from "@t3tools/shared/usageLimits";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { newMessageId, newThreadId } from "../../lib/utils";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentShellStatus } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { isThreadRouteSnapshotAuthoritative } from "../../threadRoutes";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { useAgentProviders } from "./AgentIcon";
import { orchestrate } from "./research.logic";
import { useResearchActions } from "./useResearchActions";

const TITLE_LENGTH = 60;

/** The row of a thread. The server leaves one of an older study out until someone opens it. */
export function useThreadRow(environmentId: EnvironmentId, threadId: string | null) {
  const ref = threadId === null ? null : scopeThreadRef(environmentId, ThreadId.make(threadId));
  const shell = useQuietThreadShell(ref);
  const live = isThreadRouteSnapshotAuthoritative(useEnvironmentShellStatus(environmentId));
  useOpenThreadFamily(ref, live && shell === null);
  return shell;
}

/** Starts a chat with the Orchestrator, which answers questions, changes the study, and directs its agents. */
export function NewOrchestratorChat({
  environmentId,
  runId,
  folder,
  ended,
  like,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly folder: string | null;
  readonly ended: boolean;
  /** An agent of the study: the Orchestrator gets its project, and its model when no other can work. */
  readonly like: string | null;
  readonly onStarted: (threadId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { addChat } = useResearchActions(environmentId);
  const shell = useThreadRow(environmentId, like);
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAgentProviders(environmentId);
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [request, setRequest] = useState("");
  const [picked, setPicked] = useState<ModelSelection | null>(null);
  const [starting, setStarting] = useState(false);
  const [now] = useState(() => Date.now());
  const route = withWorkflowRoute(settings, providers);
  const usable = pickRoute({
    chain: [settings.workflowOrchestratorModel, ...autoRouteChain(route)].filter(
      (entry) => entry !== null,
    ),
    providers,
    now,
  });
  const model = picked ?? usable ?? shell?.modelSelection ?? null;
  const provider = entries.find(({ instanceId }) => instanceId === model?.instanceId);
  const ready =
    shell !== null && model !== null && folder !== null && !starting && request.trim() !== "";
  const start = async () => {
    if (!ready) return;
    setStarting(true);
    const threadId = newThreadId();
    const { projectId, runtimeMode } = shell;
    const createdAt = new Date().toISOString();
    const [line = ""] = request.trim().split("\n");
    const result = await startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: orchestrate(request, { folder, runId, threadId }),
          attachments: [],
        },
        modelSelection: model,
        runtimeMode,
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId,
            title: line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH).trimEnd()}…` : line,
            modelSelection: model,
            runtimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt,
          },
        },
        createdAt,
      },
    });
    setStarting(false);
    if (result._tag === "Success") {
      addChat(runId, threadId);
      return onStarted(threadId);
    }
    toastManager.add({
      type: "error",
      title: gt`Could not send the message`,
      description:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
    });
  };
  const examples = ended
    ? [gt`Summarize the results`, gt`Improve the writing of the paper`, gt`Run another experiment`]
    : [gt`Summarize the progress`, gt`Add an experiment`, gt`Change what comes next`];
  return (
    <form
      className="m-auto flex w-full max-w-2xl flex-col gap-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void start();
      }}
    >
      <h2 className="text-center text-xl font-medium">
        <T>What should happen with this study?</T>
      </h2>
      <div className="rounded-xl border bg-card p-2 focus-within:border-ring">
        <Textarea
          unstyled
          autoFocus
          rows={3}
          value={request}
          disabled={starting}
          aria-label={gt`Message to the Orchestrator`}
          placeholder={gt`Ask, change, or add something`}
          onChange={(event) => setRequest(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void start();
          }}
        />
        <div className="flex items-center gap-1">
          {model === null ? null : (
            <>
              <ProviderModelPicker
                environmentId={environmentId}
                activeInstanceId={model.instanceId}
                model={model.model}
                lockedProvider={null}
                instanceEntries={entries}
                modelOptionsByInstance={getCustomModelOptionsByInstance(
                  settings,
                  providers,
                  model.instanceId,
                  model.model,
                )}
                settingLabel={gt`Model`}
                onInstanceModelChange={(instanceId, slug) =>
                  setPicked(pickModelSelection(model, instanceId, slug))
                }
              />
              {provider === undefined ? null : (
                <TraitsPicker
                  provider={provider.driverKind}
                  models={provider.models}
                  model={model.model}
                  modelOptions={model.options ?? []}
                  allowPromptInjectedEffort={false}
                  onModelOptionsChange={(options) =>
                    setPicked(createModelSelection(model.instanceId, model.model, options))
                  }
                />
              )}
            </>
          )}
          <Button
            type="submit"
            size="icon"
            className="ms-auto"
            aria-label={gt`Send`}
            disabled={!ready}
          >
            <ArrowUpIcon />
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {examples.map((example) => (
          <Button
            key={example}
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setRequest(example)}
          >
            {example}
          </Button>
        ))}
      </div>
    </form>
  );
}
