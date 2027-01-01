import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  findProjectByPath,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { autoRouteChain, withWorkflowRoute } from "@t3tools/shared/usageLimits";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { FolderOpenIcon } from "lucide-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";

import {
  updateClientSettings,
  useClientSettings,
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../hooks/useSettings";
import { cn, newProjectId } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { unlockNotificationAudio } from "../../threadNotifications";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Switch } from "../ui/switch";
import { FolderDialog } from "./FolderDialog";
import {
  clearNewResearch,
  editNewResearch,
  useNewResearchDraft,
  type ComputeKind,
} from "./newResearchDraft";
import { ResearchWelcome } from "./ResearchWelcome";
import {
  agentsReady,
  commandParts,
  folderKey,
  modelLabel,
  RESEARCH_TOOLS,
  RESEARCH_WORKFLOW,
} from "./research.logic";
import { useAddInstruction } from "./useAddInstruction";

const COLAB = RESEARCH_TOOLS.colab;
const LANGUAGES = ["English", "Bahasa Indonesia"];
const OTHER = "other";

function Row({
  label,
  htmlFor,
  tall = false,
  children,
}: {
  readonly label: string;
  readonly htmlFor?: string;
  /** The label stands beside the first line of a field with several. */
  readonly tall?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "grid gap-2 sm:grid-cols-[10rem_1fr]",
        tall ? "sm:items-start sm:*:first:pt-2" : "sm:items-center",
      )}
    >
      <Label {...(htmlFor === undefined ? {} : { htmlFor })}>{label}</Label>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Off until the person turns it on, as the browser asks for their permission. */
function NotifyMe({ id }: { readonly id: string }) {
  const mode = useClientSettings((settings) => settings.notificationMode);
  const [refused, setRefused] = useState(false);
  const change = async (on: boolean) => {
    setRefused(false);
    if (!on) return updateClientSettings({ notificationMode: "off" });
    unlockNotificationAudio();
    const allowed =
      typeof Notification !== "undefined" &&
      (await Notification.requestPermission().catch(() => "denied")) === "granted";
    setRefused(!allowed);
    return updateClientSettings({
      notificationMode: allowed ? "notifications-and-sound" : "sound",
    });
  };
  return (
    <>
      <Switch id={id} checked={mode !== "off"} onCheckedChange={(on) => void change(on)} />
      {refused ? (
        <p role="status" className="mt-1.5 text-sm text-warning-foreground">
          <T>Your browser blocks notifications, so you will only hear a sound.</T>
        </p>
      ) : null}
    </>
  );
}

interface NewResearchProps {
  readonly environmentId: EnvironmentId;
  readonly onStarted: (runId: string) => void;
}

/** The form, or the welcome on a computer where no agent is signed in yet. */
export function NewResearch(props: NewResearchProps) {
  const { environmentId } = props;
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? [];
  const agents = agentsReady(providers, withWorkflowRoute(settings, providers));
  const [welcoming, setWelcoming] = useState(false);
  // Stays after the first sign-in, as a second agent is better.
  if (agents === "none" && !welcoming) setWelcoming(true);
  if (agents === "checking" && !welcoming) {
    return (
      <p role="status" className="p-6 text-sm text-muted-foreground">
        <T>Looking for agents on this computer…</T>
      </p>
    );
  }
  return welcoming || agents === "none" ? (
    <ResearchWelcome
      environmentId={environmentId}
      ready={agents === "ready"}
      onContinue={() => setWelcoming(false)}
    />
  ) : (
    <NewResearchForm {...props} />
  );
}

function NewResearchForm({ environmentId, onStarted }: NewResearchProps) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? [];
  const route = withWorkflowRoute(settings, providers);
  const chain = autoRouteChain(route);
  const onlyProvider = new Set(chain.map(({ instanceId }) => instanceId)).size < 2;
  const hasColab = settings.mcpServers[COLAB.name]?.enabled === true;
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const start = useAtomCommand(serverEnvironment.startWorkflow, {
    label: "research start",
    reportFailure: false,
  });
  const { folder, instructions, added, compute, ssh, dir, language, otherLanguage, checkpoints } =
    useNewResearchDraft();
  const add = useAddInstruction(environmentId);
  const [browsing, setBrowsing] = useState(false);
  const needsColab = compute === "colab" && !hasColab;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const computeLabels: Record<ComputeKind, string> = {
    local: gt`This computer`,
    ssh: gt`RunPod or SSH`,
    colab: gt`Google Colab`,
  };

  const begin = async (): Promise<string | null> => {
    const project = folder.trim().replace(/(?<=[^:\\/])[\\/]+$/, "");
    if (findProjectByPath(projects, project) === undefined) {
      const created = await createProject({
        environmentId,
        input: {
          projectId: newProjectId(),
          title: inferProjectTitleFromPath(project),
          workspaceRoot: project,
          createWorkspaceRootIfMissing: false,
          defaultModelSelection: null,
        },
      });
      if (created._tag === "Failure") {
        if (isAtomCommandInterrupted(created)) return null;
        setError(gt`Could not open this folder. Check that the path exists.`);
        return null;
      }
    }
    const note = `${project}\n${instructions}`;
    if (instructions.trim() !== "" && note !== added) {
      await add(project, instructions);
      editNewResearch({ added: note });
    }
    const input = {
      project,
      checkpoints,
      language: language === OTHER ? otherLanguage.trim() : language,
      compute:
        compute === "ssh"
          ? { kind: compute, command: commandParts(ssh), dir: dir.trim() }
          : { kind: compute },
    };
    // The folder is the key, so a folder already being researched opens that run. One that ended
    // gives the next its key.
    for (let idempotencyKey = folderKey(project); ;) {
      const started = await start({
        environmentId,
        input: { workflow: RESEARCH_WORKFLOW, input, idempotencyKey },
      });
      if (started._tag === "Failure") {
        if (isAtomCommandInterrupted(started)) return null;
        throw squashAtomCommandFailure(started);
      }
      if (started.value.endedAt === null) return started.value.runId;
      idempotencyKey = `${folderKey(project)}#${started.value.runId}`;
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const runId = await begin();
      if (runId !== null) {
        clearNewResearch();
        onStarted(runId);
      }
    } catch (cause) {
      setError(thrownErrorMessage(cause, m) ?? gt`Could not start the research.`);
    }
    setBusy(false);
  };

  return (
    <form
      className="mx-auto flex w-full max-w-2xl flex-col gap-5 p-6"
      onSubmit={(event) => void submit(event)}
    >
      <h2 className="text-lg font-semibold">
        <T>New research</T>
      </h2>
      <Row label={gt`Project folder`} htmlFor={`${id}-folder`}>
        <div className="flex gap-2">
          <Input
            id={`${id}-folder`}
            list={`${id}-folders`}
            value={folder}
            onChange={(event) => editNewResearch({ folder: event.target.value })}
            autoComplete="off"
            spellCheck={false}
            required
          />
          <Button type="button" variant="outline" onClick={() => setBrowsing(true)}>
            <FolderOpenIcon />
            <T>Browse</T>
          </Button>
        </div>
        {browsing ? (
          <FolderDialog
            environmentId={environmentId}
            start={folder}
            onClose={() => setBrowsing(false)}
            onPick={(picked) => {
              editNewResearch({ folder: picked });
              setBrowsing(false);
            }}
          />
        ) : null}
        <datalist id={`${id}-folders`}>
          {projects.map((project) => (
            <option key={project.id} value={project.workspaceRoot} />
          ))}
        </datalist>
      </Row>
      <Row tall label={gt`Instructions`} htmlFor={`${id}-instructions`}>
        <Textarea
          id={`${id}-instructions`}
          value={instructions}
          onChange={(event) => editNewResearch({ instructions: event.target.value })}
        />
      </Row>
      <Row label={gt`Run experiments on`}>
        <Select
          value={compute}
          onValueChange={(value) => {
            if (value !== null) editNewResearch({ compute: value });
          }}
        >
          <SelectTrigger aria-label={gt`Run experiments on`}>
            <SelectValue>{computeLabels[compute]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {(["local", "ssh", "colab"] as const).map((kind) => (
              <SelectItem key={kind} value={kind}>
                {computeLabels[kind]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </Row>
      {compute === "ssh" ? (
        <>
          <Row label={gt`SSH command`} htmlFor={`${id}-ssh`}>
            <Input
              id={`${id}-ssh`}
              value={ssh}
              onChange={(event) => editNewResearch({ ssh: event.target.value })}
              placeholder={gt`ssh -p 22 root@host`}
              autoComplete="off"
              spellCheck={false}
              required
            />
          </Row>
          <Row label={gt`Remote folder`} htmlFor={`${id}-dir`}>
            <Input
              id={`${id}-dir`}
              value={dir}
              onChange={(event) => editNewResearch({ dir: event.target.value })}
              spellCheck={false}
              required
            />
          </Row>
        </>
      ) : null}
      {needsColab ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <T>Google Colab needs the Colab MCP server.</T>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              updateSettings({
                mcpServers: {
                  [COLAB.name]: COLAB.config,
                },
              })
            }
          >
            <T>Add server</T>
          </Button>
        </div>
      ) : null}
      <Row label={gt`Paper language`}>
        <Select
          value={language}
          onValueChange={(value) => {
            if (value !== null) editNewResearch({ language: value });
          }}
        >
          <SelectTrigger aria-label={gt`Paper language`}>
            <SelectValue>{language === OTHER ? gt`Other` : language}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {LANGUAGES.map((value) => (
              <SelectItem key={value} value={value}>
                {value}
              </SelectItem>
            ))}
            <SelectItem value={OTHER}>{gt`Other`}</SelectItem>
          </SelectPopup>
        </Select>
      </Row>
      {language === OTHER ? (
        <Row label={gt`Write your language`} htmlFor={`${id}-language`}>
          <Input
            id={`${id}-language`}
            value={otherLanguage}
            onChange={(event) => editNewResearch({ otherLanguage: event.target.value })}
            maxLength={60}
            required
          />
        </Row>
      ) : null}
      <Row label={gt`Ask for my approval`} htmlFor={`${id}-approval`}>
        <Switch
          id={`${id}-approval`}
          checked={checkpoints}
          onCheckedChange={(checked) => editNewResearch({ checkpoints: Boolean(checked) })}
        />
      </Row>
      <Row label={gt`Notify me when needed`} htmlFor={`${id}-notify`}>
        <NotifyMe id={`${id}-notify`} />
      </Row>
      <Row label={gt`Models`}>
        <div className="flex min-w-0 items-center gap-3 text-sm">
          <span className="min-w-0 break-words">
            {chain.length > 0
              ? chain.map((entry) => modelLabel(entry, providers)).join(" → ")
              : route.defaultModelSelection !== null
                ? modelLabel(route.defaultModelSelection, providers)
                : gt`No agent is signed in`}
            {settings.workflowOrchestratorModel === null ? null : (
              <span className="block">
                {gt`Orchestrator: ${{ model: modelLabel(settings.workflowOrchestratorModel, providers) }}`}
              </span>
            )}
            {settings.workflowWriterModel === null ? null : (
              <span className="block">
                {gt`Paper writer: ${{ model: modelLabel(settings.workflowWriterModel, providers) }}`}
              </span>
            )}
          </span>
          <Link
            to="/settings/research"
            hash="research-models"
            className="shrink-0 underline underline-offset-2"
          >
            <T>Change</T>
          </Link>
        </div>
        {onlyProvider ? (
          <p role="status" className="mt-1.5 text-sm text-warning-foreground">
            <T>
              Sign in to a second agent, such as Claude Code, Codex, or Antigravity, in Settings.
              With only one, the same provider reviews its own work, and research waits when its
              quota runs out.
            </T>
          </p>
        ) : null}
      </Row>
      {error === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button
        type="submit"
        className="self-start"
        disabled={
          busy ||
          needsColab ||
          folder.trim() === "" ||
          (language === OTHER && otherLanguage.trim() === "") ||
          route.defaultModelSelection === null
        }
      >
        {busy ? <T>Starting…</T> : <T>Start research</T>}
      </Button>
    </form>
  );
}
