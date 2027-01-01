// Agent steps as threads: a step's turn is an ordinary thread turn that was asked for a result.
import {
  CommandId,
  MessageId,
  ProjectId,
  ThreadId,
  type RunId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings as ServerSettingsValues } from "@t3tools/contracts/settings";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@t3tools/provider-core/server/subagentProjection";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import { replaceHiddenModel } from "@t3tools/shared/listedModels";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  autoRouteChain,
  pickReviewer,
  pickRoute,
  resolveNewThreadModelSelection,
  withWorkflowRoute,
} from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as OrchestrationMcp from "../mcp/OrchestratorMcpService.ts";
import { OrchestratorCommandRejectedError } from "../orchestration-v2/Orchestrator.ts";
import {
  afterRefusal,
  isAutoRouted,
  latestUsageContinuation,
  UNKNOWN_RESET_MS,
} from "../orchestration-v2/autoRoute.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { recheckProviders } from "../provider/recheckProviders.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as WorkflowAgentLinks from "./WorkflowAgentLinks.ts";
import {
  type AgentModel,
  agentMessageId,
  isProjectPath,
  launchOnContinue,
  WorkflowAgentError,
  WorkflowAgents,
} from "./WorkflowAgents.ts";
import { noteReference } from "./runReferences.ts";
import { type IssueAddress, linkedPullRequestReferences, WorkflowForge } from "./WorkflowForge.ts";
import { withoutRoutineSpans } from "@t3tools/shared/observability";

// A turn can run for hours. Each look is bounded so a wait that lost its event is asked again.
const WAIT_SLICE = Duration.minutes(10);
// Auto route sweeps every few seconds, so a limited turn's continuation shows up soon after.
const ROUTE_POLL = Duration.seconds(5);
/** Auto route gets this long after a limit ended to carry the turn on. */
const LIMIT_GRACE_MS = 3 * 60_000;
const ISSUE_LINK_TIMEOUT = Duration.seconds(30);

// A message refused before it was stored says why (such as its length), so the script can fix it.
const isRejected = Schema.is(OrchestratorCommandRejectedError);
const isLaunchError = Schema.is(ThreadLaunch.ThreadLaunchError);
const refusalOf = (cause: unknown): string | undefined =>
  isRejected(cause)
    ? typeof cause.cause === "string"
      ? cause.cause
      : undefined
    : isLaunchError(cause)
      ? refusalOf(cause.cause)
      : undefined;

const failed = (reason: string) => (cause: unknown) =>
  new WorkflowAgentError({
    reason: `${reason}: ${refusalOf(cause) ?? (cause instanceof Error ? cause.message : String(cause))}`,
  });

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const linked = yield* WorkflowAgentLinks.make;
  const forge = yield* WorkflowForge;
  const threadIssues = yield* ThreadIssueService.ThreadIssueService;
  const scope = yield* Effect.scope;
  // The step records its turn only once `start` returns, so a slow or down tracker must not
  // hold that up or cost the step its agent.
  const showIssue = (issue: IssueAddress | undefined, threadId: string) =>
    issue === undefined
      ? Effect.void
      : forge.issues.read(issue).pipe(
          Effect.flatMap((detail) =>
            threadIssues.link({
              threadId: ThreadId.make(threadId),
              ref: {
                projectId: detail.projectId,
                tracker: detail.tracker,
                host: detail.host,
                scope: detail.scope,
                key: detail.key,
              },
              url: detail.url,
              displayKey: detail.displayKey,
              title: detail.title,
              source: "agent",
            }),
          ),
          Effect.timeout(ISSUE_LINK_TIMEOUT),
          Effect.catch((error) =>
            Effect.logWarning("Could not link a workflow agent's thread to its issue", {
              threadId,
              cause: error,
            }),
          ),
          Effect.onInterrupt(() =>
            Effect.logWarning("Stopped linking a workflow agent's thread to its issue", {
              threadId,
            }),
          ),
          Effect.forkIn(scope),
          Effect.asVoid,
        );
  // What the agent opened or linked while it worked is part of what its step touched.
  const noteLinked = (threadId: ThreadId, sinceMillis: number | undefined) =>
    threads.getThreadShell(threadId).pipe(
      Effect.flatMap((shell) =>
        shell === null
          ? Effect.void
          : Effect.forEach(linkedPullRequestReferences(shell, sinceMillis), noteReference, {
              discard: true,
            }),
      ),
      Effect.ignore,
    );
  const here = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  /** The linked environment a step names, or nothing when it names this one. */
  const elsewhere = (environment: string | undefined) =>
    environment === here ? undefined : environment;

  const projectDefaults = Effect.fn("WorkflowAgentThreads.projectDefaults")(function* (
    projectId: ProjectId,
  ) {
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError(failed("Could not read the project")));
    if (Option.isNone(project)) {
      return yield* new WorkflowAgentError({ reason: `Project ${projectId} was not found.` });
    }
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(failed("Could not read settings")),
    );
    return {
      defaults: withWorkflowRoute(
        resolveProjectSettings(current, projectId, project.value).settings,
        yield* providers.getProviders,
      ),
      workspaceRoot: project.value.workspaceRoot,
    };
  });

  /** The model a step names, with the options saved for it when the step gives none. */
  const namedSelection = (
    named: AgentModel,
    models: {
      readonly settings: ServerSettingsValues;
      readonly providers: ReadonlyArray<ServerProvider>;
    },
    cwd: string,
  ): ModelSelection => {
    const instanceId = ProviderInstanceId.make(named.instanceId);
    const provider = OrchestrationMcp.withWorkspaceModels(models.providers, cwd).find(
      (candidate) => candidate.instanceId === instanceId,
    );
    const options =
      named.options ??
      (provider && OrchestrationMcp.savedModelOptions(models.settings, provider, named.model));
    return { instanceId, model: named.model, ...(options === undefined ? {} : { options }) };
  };

  const projectIdOf = Effect.fn("WorkflowAgentThreads.projectIdOf")(function* (project: string) {
    if (!isProjectPath(project)) return ProjectId.make(project);
    const found = yield* projects
      .getByWorkspaceRoot(project)
      .pipe(Effect.mapError(failed("Could not read the project")));
    if (Option.isNone(found)) {
      return yield* new WorkflowAgentError({
        reason: `No project is registered at ${project}.`,
      });
    }
    return found.value.id;
  });

  /** An auto-route model from another provider than the reviewed thread's, if one can work now. */
  const reviewerFor = Effect.fn("WorkflowAgentThreads.reviewerFor")(function* (
    reviewed: string,
    turn: number,
    defaults: Effect.Success<ReturnType<typeof projectDefaults>>["defaults"],
    projectId: ProjectId,
  ) {
    const shell = yield* threads
      .getThreadShell(ThreadId.make(reviewed))
      .pipe(Effect.mapError(failed("Could not read the thread to review")));
    if (shell === null) return null;
    return pickReviewer({
      chain: autoRouteChain(defaults),
      author: shell.modelSelection.instanceId,
      turn,
      providers: yield* providers.getProviders,
      settings: defaults,
      projectId,
      now: DateTime.toEpochMillis(yield* DateTime.now),
    });
  });

  const runsOf = (threadId: ThreadId) =>
    threads.getThreadRecords(threadId, ["runs"]).pipe(
      Effect.map(({ runs }) => runs),
      Effect.mapError(failed("Could not read the thread's turns")),
    );

  /** When auto route no longer looks at a turn that was refused for usage, with some time to spare. */
  const limitEnds = Effect.fn("WorkflowAgentThreads.limitEnds")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const { turnItems } = yield* threads
      .getThreadRecords(threadId, ["turnItems"], {
        turnItemRunId: runId,
        turnItemTypes: ["error"],
      })
      .pipe(Effect.mapError(failed("Could not read the turn's failure")));
    const resets = turnItems.flatMap((item) =>
      item.type === "error" && item.failure.resetAt ? [Date.parse(item.failure.resetAt)] : [],
    );
    const now = yield* Clock.currentTimeMillis;
    return Math.max(now, resets.at(-1) ?? now + UNKNOWN_RESET_MS) + LIMIT_GRACE_MS;
  });

  /**
   * The turn that carries on one its provider refused for usage. Null when nothing will: the
   * thread is not auto-routed, the turn failed for another reason, or its limit is over and the
   * step has to begin anew. "stopped" when someone wants it to stay stopped.
   */
  const awaitRoute = Effect.fn("WorkflowAgentThreads.awaitRoute")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const until = yield* limitEnds(threadId, runId);
    while (true) {
      const next = latestUsageContinuation(yield* runsOf(threadId), runId);
      if (next !== runId) return next;
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      const then = afterRefusal(shell, runId, until, yield* Clock.currentTimeMillis);
      if (then === "stopped") return then;
      if (
        shell === null ||
        then === "over" ||
        !isAutoRouted(
          (yield* projectDefaults(shell.projectId)).defaults,
          shell.modelSelection,
          true,
        )
      )
        return null;
      yield* Effect.sleep(ROUTE_POLL);
    }
  });

  const agents = WorkflowAgents.of({
    start: Effect.fn("WorkflowAgentThreads.start")(function* (input) {
      const id = agentMessageId(input.key);
      const environment = elsewhere(input.environment);
      if (environment !== undefined) return yield* linked.start(input, environment, id, here);
      const commandId = CommandId.make(id);
      const messageId = MessageId.make(id);
      const outputSchema =
        input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema };

      if (input.thread !== undefined) {
        if (input.launch !== undefined) return yield* launchOnContinue;
        const threadId = ThreadId.make(input.thread);
        const shell = yield* threads
          .getThreadShell(threadId)
          .pipe(Effect.mapError(failed("Could not read the thread to continue")));
        if (shell === null || shell.deletedAt !== null) {
          return yield* new WorkflowAgentError({
            reason: `Thread ${input.thread} no longer exists, so it cannot be continued.`,
          });
        }
        const sent = yield* threads
          .sendToThread({
            projectId: shell.projectId,
            commandId,
            threadId,
            messageId,
            text: input.prompt,
            attachments: [],
            mode: "queue",
            ...outputSchema,
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(Effect.mapError(failed("Could not send to the thread")));
        yield* showIssue(input.issue, threadId);
        return { threadId, turnId: sent.run.id };
      }

      if (input.project === undefined) {
        return yield* new WorkflowAgentError({
          reason: "An agent step needs a `project` to start in, or a `thread` to continue.",
        });
      }
      const projectId = yield* projectIdOf(input.project);
      if (input.reviewOf !== undefined || input.writer === true || input.lead === true)
        yield* recheckProviders(providers);
      const { defaults, workspaceRoot } = yield* projectDefaults(projectId);
      const models = { settings: defaults, providers: yield* providers.getProviders };
      const reviewer =
        input.model === undefined && input.reviewOf !== undefined
          ? yield* reviewerFor(input.reviewOf, input.reviewTurn ?? 0, defaults, projectId)
          : null;
      // With no usage left on it, the work starts on the order of the others.
      const chosen =
        input.writer === true
          ? defaults.workflowWriterModel
          : input.lead === true
            ? defaults.workflowOrchestratorModel
            : null;
      const preferred =
        input.model === undefined && chosen !== null
          ? pickRoute({
              chain: [chosen],
              ...models,
              projectId,
              now: DateTime.toEpochMillis(yield* DateTime.now),
            })
          : null;
      const modelSelection: ModelSelection | undefined =
        reviewer ??
        preferred ??
        (input.model === undefined
          ? (resolveNewThreadModelSelection({
              defaultSelection: replaceHiddenModel(
                models,
                projectId,
                defaults.defaultModelSelection,
              ),
              fallbackSelection: replaceHiddenModel(
                models,
                projectId,
                defaults.fallbackModelSelection,
              ),
              ...models,
              projectId,
              now: DateTime.toEpochMillis(yield* DateTime.now),
            }).selection ?? undefined)
          : namedSelection(
              input.model,
              models,
              input.launch?.workspace?.type === "existing_worktree"
                ? input.launch.workspace.worktreePath
                : workspaceRoot,
            ));
      if (modelSelection === undefined) {
        return yield* new WorkflowAgentError({
          reason: `Project ${input.project} has no default model. Give the agent step a \`model\`.`,
        });
      }
      const launched = yield* launches
        .launch({
          commandId,
          threadId: ThreadId.make(id),
          projectId,
          title: input.title,
          titleRenamed: true,
          modelSelection,
          runtimeMode: input.launch?.runtimeMode ?? defaults.defaultRuntimeMode,
          interactionMode: input.launch?.interactionMode ?? "default",
          workspaceStrategy: input.launch?.workspace ?? { type: "root" },
          initialMessage: { messageId, text: input.prompt, attachments: [], ...outputSchema },
          createdBy: "system",
          creationSource: "server",
          workflowRun: { environmentId: here, ...input.origin },
        })
        .pipe(Effect.mapError(failed("Could not start the thread")));
      const run = launched.projection.runs.find(
        (candidate) => candidate.userMessageId === messageId,
      );
      if (run === undefined) {
        return yield* new WorkflowAgentError({
          reason: `Thread ${launched.threadId} started without a turn for its first message.`,
        });
      }
      yield* showIssue(input.issue, launched.threadId);
      return { threadId: launched.threadId, turnId: run.id };
    }),
    result: Effect.fn("WorkflowAgentThreads.result")(function* (turn, options) {
      const environment = elsewhere(turn.environment);
      if (environment !== undefined) return yield* linked.result(turn, environment, options);
      const threadId = ThreadId.make(turn.threadId);
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null) {
        return yield* new WorkflowAgentError({
          reason: `Thread ${turn.threadId} no longer exists.`,
        });
      }
      let turnRunId = turn.turnId as RunId;
      // The newest turn already seen to end without the result, so quiet is not restarted by it.
      let quietSince = -1;
      while (true) {
        const waited = yield* threads
          .waitForThread({
            projectId: shell.projectId,
            threadId,
            runId: turnRunId,
            timeoutMs: Duration.toMillis(WAIT_SLICE),
          })
          .pipe(Effect.mapError(failed("Could not wait for the turn")));
        let run = waited.run;
        if (waited.timedOut || run === null) continue;
        if (run.status === "failed") {
          yield* recheckProviders(providers);
          const next = yield* awaitRoute(threadId, run.id);
          if (next === "stopped") {
            return { ending: "stopped" as const, detail: "stopped at a usage limit", reply: "" };
          }
          if (next !== null) {
            turnRunId = next;
            continue;
          }
        }
        // The agent may have ended its turn to wait for something that will wake it.
        const quiet = options?.quiet;
        const owes = (candidate: NonNullable<typeof waited.run>) =>
          candidate.status === "completed" &&
          candidate.outputSchema !== undefined &&
          candidate.output === undefined;
        while (owes(run)) {
          if (quiet === undefined) break;
          const owed: ThreadManagement.ThreadManagementWaitResult = yield* threads
            .waitForThread({
              projectId: shell.projectId,
              threadId,
              runId: run.id,
              untilOutput: true,
              timeoutMs: Duration.toMillis(quiet),
            })
            .pipe(Effect.mapError(failed("Could not wait for the turn's result")));
          if (owed.run === null) break;
          run = owed.run;
          if (!owed.timedOut) continue;
          // Quiet is counted from the thread's last turn, so one under way is waited out first.
          const latest = yield* threads
            .waitForThread({
              projectId: shell.projectId,
              threadId,
              timeoutMs: Duration.toMillis(WAIT_SLICE),
            })
            .pipe(Effect.mapError(failed("Could not wait for the thread")));
          if (latest.run === null || latest.run.id === run.id) break;
          if (!latest.timedOut && latest.run.ordinal <= quietSince) break;
          quietSince = latest.timedOut ? quietSince : latest.run.ordinal;
        }
        yield* noteLinked(threadId, turn.startedAt);
        if (run.status !== "completed") {
          // Interrupted or cancelled is someone stopping it; the rest is the turn dying.
          const ending = run.status === "failed" ? ("failed" as const) : ("stopped" as const);
          const records = yield* threads
            .getThreadRecords(threadId, ["turnItems"], {
              turnItemRunId: run.id,
              turnItemTypes: ["error"],
            })
            .pipe(Effect.mapError(failed("Could not read the turn's failure")), Effect.result);
          if (Result.isFailure(records)) {
            // A stopped turn only needs the detail for display. A failed turn needs it to decide
            // whether to start another turn.
            if (ending === "stopped") return { ending, detail: run.status, reply: "" };
            return { ending: "unreadable" as const, detail: records.failure.reason, reply: "" };
          }
          const items = records.success.turnItems;
          const error = items.findLast((item) => item.type === "error")?.failure.message;
          const failure = latestRootProviderFailure(run, items);
          return {
            ending,
            detail: error ? `${run.status}: ${error}` : run.status,
            reply: "",
            ...(failure?.class === "usage_limit" ? { usageLimited: true } : {}),
            // ACP's stop reason, which the Claude adapter reports under the same code.
            ...(failure?.code === "refusal" ? { refused: true } : {}),
          };
        }
        const records = yield* threads
          .getThreadRecords(threadId, ["messages", "turnItems", "providerTurns"], {
            messageRoles: ["assistant"],
            messageRunIds: [run.id],
            turnItemRunId: run.id,
            turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
            providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
          })
          .pipe(Effect.mapError(failed("Could not read the turn's reply")));
        return {
          ending: "completed" as const,
          detail: "",
          reply: subagentResultForRun(records, run).text,
          ...(run.output === undefined ? {} : { output: run.output.value }),
        };
      }
    }),
    interrupt: Effect.fn("WorkflowAgentThreads.interrupt")(function* (target, options) {
      const environment = elsewhere(target.environment);
      if (environment !== undefined)
        return yield* linked.interrupt(target.threadId, environment, target.turnId, options);
      const thread = target.threadId;
      const threadId = ThreadId.make(thread);
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null) return "ended" as const;
      // Auto route may have carried the turn on, so stopping it stops the turn that runs now.
      const turnId =
        target.turnId === undefined
          ? undefined
          : latestUsageContinuation(yield* runsOf(threadId), target.turnId as RunId);
      const stopped = yield* threads
        .interruptThread({
          projectId: shell.projectId,
          threadId,
          commandId: CommandId.make(
            `workflow:interrupt:${thread}:${target.turnId ?? ""}:${yield* Clock.currentTimeMillis}`,
          ),
          reason: options?.reason ?? "Its workflow run was cancelled",
          ...(turnId === undefined ? {} : { runId: turnId, followRestart: true }),
        })
        .pipe(Effect.mapError(failed("Could not stop the thread")));
      if (stopped.type === "interrupt_requested") return "stopped" as const;
      // A turn that waits for usage has ended already, and would go on at the reset. A settled
      // thread does not.
      if (shell.lastErrorClass === "usage_limit") {
        yield* threads
          .dispatch({
            type: "thread.settle",
            commandId: CommandId.make(`workflow:settle:${thread}:${target.turnId ?? ""}`),
            threadId,
          })
          .pipe(Effect.mapError(failed("Could not stop the thread")));
      }
      return "ended" as const;
    }),
  });
  // Thread launches and sends are user work, not engine bookkeeping, so they are never sampled.
  return WorkflowAgents.of({
    start: Effect.fnUntraced(function* (input) {
      return yield* withoutRoutineSpans(agents.start(input));
    }),
    result: Effect.fnUntraced(function* (turn, options) {
      return yield* withoutRoutineSpans(agents.result(turn, options));
    }),
    interrupt: Effect.fnUntraced(function* (target, options) {
      return yield* withoutRoutineSpans(agents.interrupt(target, options));
    }),
  });
});

export const layer = Layer.effect(WorkflowAgents, make);
