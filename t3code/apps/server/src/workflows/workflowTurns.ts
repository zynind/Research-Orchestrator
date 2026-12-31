import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowStep, WorkflowTurn } from "@t3tools/contracts/workflow";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";

/**
 * Who did the work of a run's agent steps, and when. A step only names its thread, whose model
 * changes when another one takes over, so each turn is reported with the model that ran it. A
 * thread that cannot be read is left out.
 */
export const workflowTurns = Effect.fn("workflowTurns")(function* (
  threads: Pick<ThreadManagementService["Service"], "getThreadRecords" | "getThreadShell">,
  steps: ReadonlyArray<Pick<WorkflowStep, "threadId" | "environmentId">>,
) {
  const ids = new Set(
    steps.flatMap(({ threadId, environmentId }) =>
      threadId === null || environmentId !== null ? [] : [threadId],
    ),
  );
  const turns = yield* Effect.forEach(
    ids,
    Effect.fnUntraced(
      function* (id) {
        const threadId = ThreadId.make(id);
        const { runs } = yield* threads.getThreadRecords(threadId, ["runs"]);
        const shell = yield* threads.getThreadShell(threadId);
        const refused = new Set(
          runs.flatMap(({ usageLimitContinuationOfRunId: before }) => (before ? [before] : [])),
        );
        const last = shell?.lastErrorClass === "usage_limit" ? shell.latestRunId : null;
        return runs
          .filter(({ status }) => status !== "queued")
          .map((run): WorkflowTurn => {
            const recovery = shell?.limitRecovery;
            return {
              threadId: id,
              instanceId: run.modelSelection.instanceId,
              model: run.modelSelection.model,
              startedAt: DateTime.formatIso(run.startedAt ?? run.requestedAt),
              endedAt: run.completedAt === null ? null : DateTime.formatIso(run.completedAt),
              limited: refused.has(run.id) || run.id === last,
              tookOver: run.usageLimitContinuationOfRunId !== undefined,
              resumesAt:
                run.id === last && recovery?.runId === run.id && recovery.autoResume
                  ? recovery.resetAt
                  : null,
            };
          });
      },
      Effect.orElseSucceed((): ReadonlyArray<WorkflowTurn> => []),
    ),
    { concurrency: 4 },
  );
  return turns.flat().sort((left, right) => left.startedAt.localeCompare(right.startedAt));
});
