import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  type RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2WorkflowOrigin,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import { afterRefusal } from "./autoRoute.ts";
import * as AutoRouteWorker from "./AutoRouteWorker.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const claude: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "opus-test",
};
const codex: ModelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-test" };
const drivers = {
  [claude.instanceId]: ProviderDriverKind.make("claudeAgent"),
  [codex.instanceId]: ProviderDriverKind.make("codex"),
};

const serverProvider = (selection: ModelSelection) => ({
  instanceId: selection.instanceId,
  driver: drivers[selection.instanceId]!,
  enabled: true,
  installed: true,
  version: null,
  status: "ready" as const,
  auth: { status: "authenticated" as const },
  checkedAt: "2026-12-22T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
});

/** A thread on Claude whose turn is running, with the auto-route sweep under manual control. */
const limitedThread = (
  pool: ReadonlyArray<ModelSelection>,
  body: (t: {
    readonly turns: ReadonlyArray<McpToolkitSupport.ScriptedStartedTurn>;
    readonly emit: (
      events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
    ) => Effect.Effect<void>;
    readonly refuse: (index: number, hours?: number) => Effect.Effect<void, never, Scope.Scope>;
    readonly sweep: Effect.Effect<void>;
    readonly projection: Effect.Effect<
      Effect.Success<ReturnType<Orchestrator.OrchestratorV2["Service"]["getThreadProjection"]>>
    >;
  }) => Effect.Effect<void, never, Scope.Scope>,
  workflowRun?: OrchestrationV2WorkflowOrigin,
  registry = ProviderRegistryMock.layer([serverProvider(claude), serverProvider(codex)]),
  saved: Partial<ServerSettings> = {},
  study = false,
) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("auto-route");
    if (study) {
      const files = yield* FileSystem.FileSystem;
      yield* files.makeDirectory(`${cwd}/.research`);
      yield* files.writeFileString(`${cwd}/.research/STATE.md`, "# State");
    }
    const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
    const adapter = (selection: ModelSelection) =>
      McpToolkitSupport.makeScriptedProviderAdapter({
        instanceId: selection.instanceId,
        driver: drivers[selection.instanceId]!,
        model: selection.model,
        cwd,
        capabilities: ClaudeProviderCapabilities,
        turns,
        onInterrupt: ({ providerTurnId }) =>
          Effect.suspend(() => {
            const { turn, events } = turns.find(
              (entry) => `provider-turn:${entry.turn.attemptId}` === providerTurnId,
            )!;
            return Queue.offer(events, {
              type: "turn.terminal",
              driver: drivers[selection.instanceId]!,
              providerThreadId: turn.providerThread.id,
              providerTurnId,
              runOrdinal: turn.runOrdinal,
              status: "interrupted",
              failure: null,
              threadDisposition: "reusable",
            }).pipe(Effect.asVoid);
          }),
      });
    const settings = { defaultModelSelection: claude, autoRoutePool: pool, ...saved };
    const sweeps = new Map<string, Effect.Effect<void>>();
    const base = McpToolkitSupport.makeMcpTestBaseLayer({
      prefix: "t3-auto-route-",
      name: "auto-route",
      adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([adapter(claude), adapter(codex)]),
      settings,
      environmentDescriptor: descriptorOf(EnvironmentId.make("environment:auto-route"), "Route"),
    });
    const layerTest = AutoRouteWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(Scheduler.Scheduler, {
            register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
              Effect.gen(function* () {
                const context = yield* Effect.context<R>();
                sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
              }),
          }),
          registry,
          // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the thread belongs to no stored project
          Layer.mock(ProjectService.ProjectService)({
            getById: (projectId) =>
              Effect.succeed(
                study
                  ? Option.some({
                      id: projectId,
                      title: "Study",
                      workspaceRoot: cwd,
                      defaultModelSelection: null,
                      scripts: [],
                      createdAt: "2026-12-22T00:00:00.000Z",
                      updatedAt: "2026-12-22T00:00:00.000Z",
                      deletedAt: null,
                    })
                  : Option.none(),
              ),
          }),
        ),
      ),
      Layer.provideMerge(base),
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("thread:auto-route");
      const projection = orchestrator.getThreadProjection(threadId).pipe(Effect.orDie);
      const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
        eventSink
          .latestSequence()
          .pipe(
            Effect.flatMap((after) =>
              orchestrator
                .streamDomainEventsFrom(after)
                .pipe(Stream.filter(predicate), Stream.take(1), Stream.runDrain, Effect.forkScoped),
            ),
          );
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make("project:auto-route"),
        title: "Research",
        modelSelection: claude,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        createdBy: "user",
        creationSource: "web",
        ...(workflowRun === undefined ? {} : { workflowRun }),
      });
      const running = yield* watch(
        (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
      );
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("start"),
        threadId,
        messageId: MessageId.make("message:start"),
        text: "Implement the training pipeline",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();
      yield* Fiber.join(running);
      const emit = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>) =>
        Effect.forEach(events, (event) => Queue.offer(turns[0]!.events, event), { discard: true });
      yield* body({
        turns,
        emit,
        projection,
        sweep: Effect.andThen(
          Effect.suspend(() => sweeps.get("auto-route")!),
          worker.drain(),
        ).pipe(Effect.orDie),
        refuse: Effect.fnUntraced(function* (index, hours = 5) {
          const { turn, events } = turns[index]!;
          const driver = drivers[turn.providerThread.providerInstanceId]!;
          const now = yield* DateTime.now;
          const providerTurn = yield* orchestrator.streamDomainEventsFrom(0).pipe(
            Stream.filterMap((event) =>
              event.type === "provider-turn.updated" &&
              event.payload.runAttemptId === turn.attemptId
                ? Result.succeed(event.payload)
                : Result.failVoid,
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          const failed = yield* watch(
            (event) => event.type === "run.updated" && event.payload.status === "failed",
          );
          yield* Queue.offer(events, {
            type: "provider_turn.updated",
            driver,
            providerTurn: { ...providerTurn, status: "failed", completedAt: now },
          });
          yield* Queue.offer(events, {
            type: "turn.terminal",
            driver,
            providerThreadId: providerTurn.providerThreadId,
            providerTurnId: providerTurn.id,
            runOrdinal: turn.runOrdinal,
            failureItemOrdinal: 1,
            status: "failed",
            failure: {
              class: "usage_limit",
              message: "Usage limit reached.",
              code: null,
              retryable: null,
              resetAt: DateTime.formatIso(DateTime.add(now, { hours })),
            },
            threadDisposition: "reusable",
          });
          yield* Fiber.join(failed);
          yield* worker.drain();
        }, Effect.orDie),
      });
    }).pipe(Effect.provide(layerTest));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("auto route", () => {
  it.effect("continues a limited thread on the next model, with its context, and stays there", () =>
    limitedThread([codex], (t) =>
      Effect.gen(function* () {
        yield* t.sweep;
        assert.equal(t.turns.length, 1, "a working model is left alone");

        yield* t.refuse(0);
        yield* t.sweep;
        const moved = yield* t.projection;
        assert.equal(t.turns.length, 2);
        assert.equal(t.turns[1]!.turn.providerThread.providerInstanceId, codex.instanceId);
        assert.deepEqual(moved.thread.modelSelection, codex);
        assert.equal(moved.runs.at(-1)!.manualContinuationOfRunId, moved.runs[0]!.id);
        assert.include(
          JSON.stringify(t.turns[1]!.turn.message),
          "Implement the training pipeline",
          "the new model's first turn carries the earlier conversation",
        );

        yield* TestClock.adjust("6 hours");
        yield* t.sweep;
        assert.equal(t.turns.length, 2, "Claude's reset does not pull the thread back");
      }),
    ),
  );

  it.effect("arms a resume at the reset when every model is out", () =>
    limitedThread([codex], (t) =>
      Effect.gen(function* () {
        yield* t.refuse(0);
        yield* t.sweep;
        yield* t.refuse(1);
        yield* t.sweep;
        const { thread, runs } = yield* t.projection;
        assert.equal(t.turns.length, 2);
        assert.equal(thread.limitRecovery?.runId, runs.at(-1)!.id);
        assert.isTrue(thread.limitRecovery?.autoResume);
      }),
    ),
  );

  it.effect("keeps looking for a study whose models are all out for longer than a day", () =>
    limitedThread(
      [codex],
      (t) =>
        Effect.gen(function* () {
          yield* t.refuse(0);
          yield* t.sweep;
          yield* t.refuse(1, 30);
          yield* t.sweep;
          assert.equal(t.turns.length, 2);
          yield* TestClock.adjust("7 hours");
          yield* t.sweep;
          assert.equal(t.turns.length, 3, "Claude's limit is over, so it goes on there");
        }),
      {
        environmentId: EnvironmentId.make("environment:auto-route"),
        runId: "run",
        workflow: "research",
        step: "design",
      },
    ),
  );

  it("ends the wait for a refused turn at its reset, and keeps one that was stopped stopped", () => {
    const runId = "run" as RunId;
    const shell = {
      archivedAt: null,
      latestRunId: runId,
      lastErrorClass: "usage_limit" as const,
      limitRecovery: null,
    };
    assert.equal(afterRefusal(shell, runId, 100, 50), "wait");
    assert.equal(afterRefusal(shell, runId, 100, 101), "over");
    const stopped = { runId, resetAt: "2026-01-01T00:00:00Z", autoResume: false, snooze: false };
    assert.equal(afterRefusal({ ...shell, limitRecovery: stopped }, runId, 100, 50), "over");
    assert.equal(
      afterRefusal(
        { ...shell, limitRecovery: { ...stopped, requestId: CommandId.make("stop") } },
        runId,
        100,
        50,
      ),
      "stopped",
    );
  });

  it.effect("does nothing without a pool", () =>
    limitedThread([], (t) =>
      Effect.gen(function* () {
        yield* t.refuse(0);
        yield* t.sweep;
        assert.equal(t.turns.length, 1);
      }),
    ),
  );

  it.effect("moves a workflow's thread to another signed-in provider without a pool", () =>
    limitedThread(
      [],
      (t) =>
        Effect.gen(function* () {
          yield* t.refuse(0);
          yield* t.sweep;
          assert.equal(t.turns.length, 2);
          assert.equal(t.turns[1]!.turn.providerThread.providerInstanceId, codex.instanceId);
        }),
      {
        environmentId: EnvironmentId.make("environment:auto-route"),
        runId: "run",
        workflow: "research",
        step: "implement/data",
      },
    ),
  );

  const order = { defaultModelSelection: codex, workflowWriterModel: claude };
  it.effect("moves a workflow's writer, whose model is not in the order", () =>
    limitedThread(
      [codex],
      (t) =>
        Effect.gen(function* () {
          yield* t.refuse(0);
          yield* t.sweep;
          assert.equal(t.turns[1]?.turn.providerThread.providerInstanceId, codex.instanceId);
        }),
      {
        environmentId: EnvironmentId.make("environment:auto-route"),
        runId: "run",
        workflow: "research",
        step: "paper",
      },
      undefined,
      order,
    ),
  );

  it.effect("moves the lead of a workflow, whose model is not in the order", () =>
    limitedThread(
      [codex],
      (t) =>
        Effect.gen(function* () {
          yield* t.refuse(0);
          yield* t.sweep;
          assert.equal(t.turns[1]?.turn.providerThread.providerInstanceId, codex.instanceId);
        }),
      {
        environmentId: EnvironmentId.make("environment:auto-route"),
        runId: "run",
        workflow: "research",
        step: "literature",
      },
      undefined,
      { defaultModelSelection: codex, workflowOrchestratorModel: claude },
    ),
  );

  it.effect("moves a chat with the Orchestrator of a study, without a pool", () =>
    limitedThread(
      [],
      (t) =>
        Effect.gen(function* () {
          yield* t.refuse(0);
          yield* t.sweep;
          assert.equal(t.turns[1]?.turn.providerThread.providerInstanceId, codex.instanceId);
        }),
      undefined,
      undefined,
      {},
      true,
    ),
  );

  it.effect("leaves a person's thread on the writer's model alone", () =>
    limitedThread(
      [codex],
      (t) =>
        Effect.gen(function* () {
          yield* t.refuse(0);
          yield* t.sweep;
          assert.equal(t.turns.length, 1);
        }),
      undefined,
      undefined,
      order,
    ),
  );

  it.effect("moves a workflow's thread to a provider repaired since it was last checked", () => {
    let repaired = false;
    const registry = Layer.effect(
      ProviderRegistry.ProviderRegistry,
      Effect.map(ProviderRegistry.ProviderRegistry, (service) => {
        const getProviders = Effect.sync(() => [
          serverProvider(claude),
          repaired
            ? serverProvider(codex)
            : {
                ...serverProvider(codex),
                checkedAt: "1969-12-31T00:00:00.000Z",
                status: "error" as const,
                auth: { status: "unknown" as const },
              },
        ]);
        return {
          ...service,
          getProviders,
          refreshInstance: (instanceId: ProviderInstanceId) =>
            Effect.suspend(() => {
              assert.equal(instanceId, codex.instanceId);
              repaired = true;
              return getProviders;
            }),
        };
      }),
    ).pipe(Layer.provide(ProviderRegistryMock.layer()));
    return limitedThread(
      [],
      (t) =>
        Effect.gen(function* () {
          yield* t.refuse(0);
          yield* t.sweep;
          assert.equal(t.turns.length, 2);
          assert.equal(t.turns[1]!.turn.providerThread.providerInstanceId, codex.instanceId);
        }),
      {
        environmentId: EnvironmentId.make("environment:auto-route"),
        runId: "run",
        workflow: "research",
        step: "implement/data",
      },
      registry,
    );
  });

  it.effect("moves a turn the provider holds open until its reset", () =>
    limitedThread([codex], (t) =>
      Effect.gen(function* () {
        const { turn } = t.turns[0]!;
        const now = yield* DateTime.now;
        yield* t.emit([
          {
            type: "turn_item.updated",
            driver: drivers[claude.instanceId]!,
            turnItem: {
              id: TurnItemId.make("item:held"),
              threadId: turn.threadId,
              runId: turn.runId,
              nodeId: turn.rootNodeId,
              providerThreadId: turn.providerThread.id,
              providerTurnId: null,
              nativeItemRef: {
                driver: drivers[claude.instanceId]!,
                nativeId: "usage-limit:turn:five_hour:1",
                strength: "weak",
              },
              parentItemId: null,
              ordinal: 5,
              type: "system_notice",
              status: "completed",
              title: "Claude usage limit reached.",
              message: "Claude usage limit reached.",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
            },
          },
        ]);
        yield* TestClock.adjust("1 second");
        yield* t.sweep;
        assert.equal(t.turns.length, 1, "the provider gets a moment to end the turn itself");
        yield* TestClock.adjust("25 seconds");
        yield* t.sweep;
        assert.equal((yield* t.projection).thread.modelSelection.instanceId, codex.instanceId);
      }),
    ),
  );
});
