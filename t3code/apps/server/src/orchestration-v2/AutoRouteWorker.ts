import { CommandId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { autoRouteChain, pickRoute, withWorkflowRoute } from "@t3tools/shared/usageLimits";
import { routineSpan } from "@t3tools/shared/observability";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { recheckProviders } from "../provider/recheckProviders.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  isAutoRouted,
  refusedModels,
  ROUTE_RUN_LOOKBACK,
  ROUTE_WINDOW_MS,
  routeCommand,
} from "./autoRoute.ts";
import { isActiveRun } from "./CommandPolicy.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

/** A thread that waits for usage is looked at again this often. */
const RECHECK_MS = 60_000;
/** A provider that ends a limited turn does so right after its notice; one still open is held. */
const HELD_GRACE_MS = 20_000;

const heldRunOf = (event: OrchestrationV2DomainEvent): RunId | null =>
  event.type === "turn-item.updated" &&
  event.payload.type === "system_notice" &&
  event.payload.nativeItemRef?.nativeId?.startsWith("usage-limit:") === true
    ? event.payload.runId
    : null;

const affectsRoute = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectService.ProjectService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const files = yield* FileSystem.FileSystem;
  const due = DueHint.make();
  const held = new Map<ThreadId, { readonly runId: RunId; readonly sinceMs: number }>();

  yield* forkParked(
    Stream.runForEach(
      orchestrator.streamReactorEvents("withTurnItems"),
      Effect.fnUntraced(function* (event) {
        const runId = heldRunOf(event);
        if (runId !== null) {
          const sinceMs = DateTime.toEpochMillis(yield* DateTime.now);
          held.set(event.threadId, { runId, sinceMs });
        } else if (!affectsRoute(event)) return;
        yield* due.invalidate;
      }),
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));

  /** Moves one stopped thread to the next model with usage left, or arms it for the reset. */
  const route = Effect.fn("AutoRouteWorker.route")(function* (
    threadId: ThreadId,
    runId: RunId,
    state: "failed" | "held",
    nowMs: number,
  ) {
    const thread = yield* projections.getThread(threadId);
    const project = Option.getOrUndefined(yield* projects.getById(thread.projectId));
    const resolved = resolveProjectSettings(
      yield* settings.getSettings,
      thread.projectId,
      project,
    ).settings;
    // The Orchestrator of a study and the agents it starts are no steps of the workflow, but keep
    // working as those do, on whichever model the person gave them.
    const besideStudy =
      thread.workflowRun === undefined &&
      project !== undefined &&
      (yield* files
        .exists(`${project.workspaceRoot}/.research/STATE.md`)
        .pipe(Effect.orElseSucceed(() => false)));
    const effective =
      thread.workflowRun === undefined && !besideStudy
        ? resolved
        : withWorkflowRoute(resolved, yield* recheckProviders(providers));
    const routed = besideStudy
      ? autoRouteChain(effective).length > 0
      : isAutoRouted(effective, thread.modelSelection, thread.workflowRun !== undefined);
    if (!routed) {
      held.delete(threadId);
      return;
    }
    const recovery = thread.limitRecovery;
    // Stop on a limited thread leaves an unarmed recovery: the user wants it to stay stopped.
    if (recovery?.runId === runId && !recovery.autoResume && recovery.requestId !== undefined)
      return;
    const { runs } = yield* threads.getThreadRecords(threadId, ["runs"], {
      latestRunLimit: ROUTE_RUN_LOOKBACK,
    });
    const run = runs.find((candidate) => candidate.id === runId);
    if (run === undefined || (state === "held" && !isActiveRun(run))) {
      held.delete(threadId);
      return;
    }
    const { turnItems } = yield* threads.getThreadRecords(threadId, ["turnItems"], {
      turnItemTypes: ["error"],
      turnItemRunIds: runs.map((candidate) => candidate.id),
    });
    const blocked: ReadonlyArray<ModelSelection> = [
      ...refusedModels(runs, turnItems, nowMs),
      ...(state === "held" ? [run.modelSelection] : []),
    ];
    const next = pickRoute({
      chain: autoRouteChain(effective),
      blocked,
      providers: yield* providers.getProviders,
      now: nowMs,
      settings: effective,
      projectId: thread.projectId,
    });
    if (next !== null) {
      held.delete(threadId);
      yield* Effect.logInfo("orchestration-v2.auto-route.moved", {
        threadId,
        runId,
        from: `${run.modelSelection.instanceId}/${run.modelSelection.model}`,
        to: `${next.instanceId}/${next.model}`,
      });
      yield* threads.dispatch(routeCommand({ threadId, runId, next, state }));
      return;
    }
    // Everything is out: a held turn resumes by itself, a failed one at its own model's reset.
    const resetAt = turnItems.findLast((item) => item.runId === runId && item.type === "error");
    const resetsAt = resetAt?.type === "error" ? (resetAt.failure.resetAt ?? null) : null;
    if (
      state === "held" ||
      resetsAt === null ||
      Date.parse(resetsAt) <= nowMs ||
      recovery?.runId === runId
    )
      return;
    yield* orchestrator.autoArmLimitRecovery({
      commandId: CommandId.make(`auto-route:arm:${runId}:${resetsAt}`),
      threadId,
      limitRecovery: { runId, resetAt: resetsAt, autoResume: true, snooze: false },
    });
  });

  return Effect.fn("AutoRouteWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const limited = (yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: false,
      snooze: false,
      activeLimitsOnly: true,
    })).filter(
      (thread) =>
        thread.archivedAt === null &&
        thread.settledOverride !== "settled" &&
        thread.latestRunCompletedAt != null &&
        // A study waits for usage as long as it takes, also for a weekly limit.
        (thread.lineage.workflowStep === true ||
          nowMs - DateTime.toEpochMillis(thread.latestRunCompletedAt) < ROUTE_WINDOW_MS),
    );
    const work = [
      ...limited.flatMap((thread) =>
        thread.latestRunId
          ? [{ threadId: thread.id, runId: thread.latestRunId, state: "failed" as const }]
          : [],
      ),
      ...[...held].flatMap(([threadId, entry]) =>
        nowMs - entry.sinceMs >= HELD_GRACE_MS
          ? [{ threadId, runId: entry.runId, state: "held" as const }]
          : [],
      ),
    ];
    for (const { threadId, runId, state } of work) {
      yield* route(threadId, runId, state, nowMs).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.auto-route.failed", { threadId, cause }),
        ),
      );
    }
    const waiting = [...held.values()].some((entry) => nowMs - entry.sinceMs < HELD_GRACE_MS);
    const wakeAt = waiting
      ? nowMs + HELD_GRACE_MS
      : work.length > 0
        ? nowMs + RECHECK_MS
        : Infinity;
    yield* due.record(readVersion, wakeAt, nowMs);
  });
});

/** Rolls threads over to the next pool model when their provider runs out of usage. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("auto-route", sweep());
  }),
);
