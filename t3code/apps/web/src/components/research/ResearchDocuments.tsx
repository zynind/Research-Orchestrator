import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowQuestion, WorkflowStep } from "@t3tools/contracts/workflow";
import { T, useGT } from "gt-react";
import { FileTextIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { WorkflowQuestionCard } from "../workflows/WorkflowRunFeed";
import {
  documentsForQuestion,
  RESEARCH_DOCUMENTS,
  researchDocuments,
  type ResearchDocument,
} from "./research.logic";

function useDocumentNames(): Record<ResearchDocument, string> {
  const gt = useGT();
  return {
    memory: gt`Shared memory`,
    assessment: gt`Plan evaluation`,
    plan: gt`Experiment design`,
    ideas: gt`Ideas tried`,
    literature: gt`Literature`,
    analysis: gt`Final analysis`,
    story: gt`Paper plan`,
  };
}

/** An agent can change a document at any time, also after the study. */
const CHECK_MS = 5_000;

function DocumentText({
  environmentId,
  folder,
  document: shown,
}: {
  readonly environmentId: EnvironmentId;
  readonly folder: string | null;
  readonly document: ResearchDocument;
}) {
  const file = useEnvironmentQuery(
    folder === null
      ? null
      : projectEnvironment.readFile({
          environmentId,
          input: {
            cwd: folder,
            relativePath: RESEARCH_DOCUMENTS[shown].path,
            allowMissing: true,
          },
        }),
  );
  const { refresh } = file;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the document that is shown, as the server does not tell when a file changes
  useEffect(() => {
    refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, CHECK_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  if (file.data === null || file.data.exists === false) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {file.error ??
          (file.isPending ? <T>Loading the document…</T> : <T>This document is not there yet.</T>)}
      </p>
    );
  }
  return (
    <ChatMarkdown
      text={file.data.contents}
      cwd={folder ?? undefined}
      environmentId={environmentId}
    />
  );
}

/** What the agents wrote down for each other and for the person. */
export function ResearchDocuments({
  environmentId,
  folder,
  steps,
}: {
  readonly environmentId: EnvironmentId;
  readonly folder: string | null;
  readonly steps: ReadonlyArray<WorkflowStep>;
}) {
  const gt = useGT();
  const names = useDocumentNames();
  const documents = researchDocuments(steps);
  const [picked, setPicked] = useState<ResearchDocument>("memory");
  return (
    <div className="mx-auto w-full max-w-3xl space-y-5 p-5">
      {documents.length < 2 ? null : (
        <ToggleGroup
          aria-label={gt`Document`}
          className="flex-wrap"
          value={[picked]}
          onValueChange={(next) => {
            const document = next[0] as ResearchDocument | undefined;
            if (document !== undefined) setPicked(document);
          }}
        >
          {documents.map((document) => (
            <Toggle key={document} value={document}>
              {names[document]}
            </Toggle>
          ))}
        </ToggleGroup>
      )}
      <DocumentText
        // Each finished step may have written to it.
        key={`${picked}:${steps.filter(({ endedAt }) => endedAt !== null).length}`}
        environmentId={environmentId}
        folder={folder}
        document={picked}
      />
    </div>
  );
}

/** A question of the run, with what to read before answering it. */
export function ResearchQuestion({
  environmentId,
  folder,
  question,
  onOpenThread,
  onPaper,
}: {
  readonly environmentId: EnvironmentId;
  readonly folder: string | null;
  readonly question: WorkflowQuestion;
  readonly onOpenThread: (threadId: string) => void;
  readonly onPaper: () => void;
}) {
  const names = useDocumentNames();
  const [open, setOpen] = useState<ResearchDocument | null>(null);
  const [shown, setShown] = useState<ResearchDocument>("plan");
  const documents = documentsForQuestion(question.name);
  return (
    <div className="space-y-2">
      <WorkflowQuestionCard
        environmentId={environmentId}
        question={question}
        // Only the text scrolls, so the choices stay in view.
        bodyClassName="max-h-[30dvh] overflow-y-auto"
        onOpenThread={({ threadId }) => onOpenThread(threadId)}
      />
      {documents.length === 0 ? null : (
        <div className="flex flex-wrap items-center gap-2">
          {question.name.startsWith("approve-paper/") ? (
            <Button size="sm" variant="outline" onClick={onPaper}>
              <FileTextIcon />
              <T>Read the paper</T>
            </Button>
          ) : null}
          {documents.map((document) => (
            <Button
              key={document}
              size="sm"
              variant="outline"
              onClick={() => {
                setShown(document);
                setOpen(document);
              }}
            >
              <FileTextIcon />
              {names[document]}
            </Button>
          ))}
        </div>
      )}
      <Dialog
        open={open !== null}
        onOpenChange={(next) => {
          if (!next) setOpen(null);
        }}
      >
        <DialogPopup className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{names[shown]}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <DocumentText environmentId={environmentId} folder={folder} document={shown} />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
