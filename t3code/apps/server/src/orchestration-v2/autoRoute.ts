import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2Command,
  OrchestrationV2Run,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import { autoRouteChain, isSameModel } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";

/** Failures older than this were left by the user before auto route could act on them. */
export const ROUTE_WINDOW_MS = 6 * 60 * 60 * 1000;
/** How long a refusal without a reset time keeps its model out of the rotation. */
export const UNKNOWN_RESET_MS = 30 * 60 * 1000;

/** The runs auto route looks back over to see which models already refused this thread. */
export const ROUTE_RUN_LOOKBACK = 12;

/**
 * Whether a thread on `selection` rolls over when that model runs out of usage. A workflow's
 * writer and lead do too, although their models need not be in the order.
 */
export function isAutoRouted(
  settings: Pick<
    ServerSettings,
    "defaultModelSelection" | "autoRoutePool" | "workflowWriterModel" | "workflowOrchestratorModel"
  >,
  selection: ModelSelection,
  ofWorkflow = false,
): boolean {
  const chain = autoRouteChain(settings);
  const chosen =
    ofWorkflow && chain.length > 0
      ? [settings.workflowWriterModel, settings.workflowOrchestratorModel]
      : [];
  return [...chain, ...chosen].some((entry) => entry !== null && isSameModel(entry, selection));
}

/** Models that refused one of `runs` for usage and whose limit has not reset yet. */
export function refusedModels(
  runs: ReadonlyArray<OrchestrationV2Run>,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
  nowMs: number,
): ReadonlyArray<ModelSelection> {
  return runs.flatMap((run) => {
    const failure = latestRootProviderFailure(run, turnItems);
    if (failure?.class !== "usage_limit") return [];
    const endedMs = DateTime.toEpochMillis(run.completedAt ?? run.requestedAt);
    const resetMs = failure.resetAt ? Date.parse(failure.resetAt) : NaN;
    const blockedUntil = resetMs > endedMs ? resetMs : endedMs + UNKNOWN_RESET_MS;
    return blockedUntil > nowMs ? [run.modelSelection] : [];
  });
}

/** Continues `runId` on `next`; a switch of provider carries the context as a handoff. */
export function routeCommand(input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly next: ModelSelection;
  /** `held`: the provider keeps the turn open until its limit resets. */
  readonly state: "failed" | "held";
}): OrchestrationV2Command {
  const id = `auto-route:${input.state}:${input.runId}:${input.next.instanceId}:${input.next.model}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(id),
    messageId: MessageId.make(id),
    threadId: input.threadId,
    modelSelection: input.next,
    text: "Continue where you left off.",
    attachments: [],
    ...(input.state === "failed"
      ? {
          manualContinuationOfRunId: input.runId,
          dispatchMode: { type: "start_immediately" as const },
        }
      : { dispatchMode: { type: "restart_active" as const, targetRunId: input.runId } }),
    createdBy: "agent",
    creationSource: "server",
  };
}

/**
 * What a workflow's step does about a turn refused for usage: wait for auto route, begin anew
 * because auto route is done with it, or stay stopped because the person wants that.
 */
export function afterRefusal(
  shell: Pick<
    OrchestrationV2ThreadShell,
    "archivedAt" | "latestRunId" | "lastErrorClass" | "limitRecovery"
  > | null,
  runId: RunId,
  /** When auto route no longer looks at the turn. */
  untilMs: number,
  nowMs: number,
): "wait" | "over" | "stopped" {
  const recovery = shell?.limitRecovery;
  const disarmed = recovery?.runId === runId && !recovery.autoResume;
  if (disarmed && recovery.requestId !== undefined) return "stopped";
  return shell === null ||
    shell.archivedAt !== null ||
    shell.latestRunId !== runId ||
    shell.lastErrorClass !== "usage_limit" ||
    disarmed ||
    nowMs > untilMs
    ? "over"
    : "wait";
}

/** The newest run that carries on `runId` after a usage limit, or that run itself. */
export function latestUsageContinuation(
  runs: ReadonlyArray<OrchestrationV2Run>,
  runId: RunId,
): RunId {
  let current = runId;
  for (const run of runs.toSorted((left, right) => left.ordinal - right.ordinal)) {
    if (
      run.manualContinuationOfRunId === current ||
      run.usageLimitContinuationOfRunId === current
    ) {
      current = run.id;
    }
  }
  return current;
}
