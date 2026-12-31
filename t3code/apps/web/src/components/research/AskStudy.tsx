import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpIcon } from "lucide-react";
import { useState } from "react";

import { newMessageId, newThreadId } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentShellStatus } from "../../state/shell";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { isThreadRouteSnapshotAuthoritative } from "../../threadRoutes";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import WorkflowThreadPane from "../workflows/WorkflowThreadPane";
import { askAboutStudy } from "./research.logic";
import { useResearchActions } from "./useResearchActions";

/** One chat for questions about the whole study. Its agent starts with the first question. */
export function AskStudy({
  environmentId,
  runId,
  folder,
  like,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly folder: string | null;
  /** An agent of the study: the one that answers gets its project and model. */
  readonly like: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { entries, keepAskThread } = useResearchActions(environmentId);
  const likeRef = like === null ? null : scopeThreadRef(environmentId, ThreadId.make(like));
  const shell = useQuietThreadShell(likeRef);
  const shellLive = isThreadRouteSnapshotAuthoritative(useEnvironmentShellStatus(environmentId));
  // The server leaves an agent of an older study out until someone opens it.
  useOpenThreadFamily(likeRef, shellLive && shell === null);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [question, setQuestion] = useState("");
  const [starting, setStarting] = useState<ThreadId | null>(null);
  const asked = entries[runId]?.askThread;
  if (asked !== undefined) {
    return (
      <WorkflowThreadPane
        key={asked}
        viaEnvironmentId={environmentId}
        threadRef={scopeThreadRef(environmentId, ThreadId.make(asked))}
      />
    );
  }
  const ready = shell !== null && folder !== null && starting === null && question.trim() !== "";
  const ask = async () => {
    if (!ready) return;
    const threadId = newThreadId();
    setStarting(threadId);
    const { projectId, modelSelection, runtimeMode } = shell;
    const createdAt = new Date().toISOString();
    const result = await startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: askAboutStudy(question, folder),
          attachments: [],
        },
        modelSelection,
        runtimeMode,
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId,
            title: gt`Questions about the study`,
            modelSelection,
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
    if (result._tag === "Success") return keepAskThread(runId, threadId);
    setStarting(null);
    toastManager.add({
      type: "error",
      title: gt`Could not send the question`,
      description:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
    });
  };
  return (
    <form
      className="m-auto flex w-full max-w-xl flex-col gap-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void ask();
      }}
    >
      <h2 className="text-center text-lg font-medium">
        <T>Ask about this study</T>
      </h2>
      <div className="flex items-end gap-2">
        <Textarea
          autoFocus
          rows={2}
          value={question}
          disabled={starting !== null}
          aria-label={gt`Your question`}
          placeholder={gt`What was found, and what is left to do?`}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void ask();
          }}
        />
        <Button type="submit" size="icon" aria-label={gt`Send`} disabled={!ready}>
          <ArrowUpIcon />
        </Button>
      </div>
    </form>
  );
}
