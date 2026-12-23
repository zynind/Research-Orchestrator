import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { workflowTurns } from "./workflowTurns.ts";

const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 0, 1, 8, minute));
const run = (id: string, instanceId: string, from: number, until: number | null, extra = {}) => ({
  id,
  status: until === null ? "running" : "completed",
  modelSelection: { instanceId, model: `${instanceId}-model` },
  requestedAt: at(from),
  startedAt: at(from),
  completedAt: until === null ? null : at(until),
  ...extra,
});

const turnsOf = (runs: ReadonlyArray<unknown>, shell: unknown) =>
  workflowTurns(
    {
      getThreadRecords: (id: string) =>
        id === "gone" ? Effect.fail("no such thread") : Effect.succeed({ runs }),
      getThreadShell: () => Effect.succeed(shell),
    } as never,
    [
      { threadId: "gone", environmentId: null },
      { threadId: "a", environmentId: null },
      { threadId: "a", environmentId: null },
      { threadId: "elsewhere", environmentId: "other" },
      { threadId: null, environmentId: null },
    ],
  );

it.effect("tells which model hit its limit and which one took over", () =>
  Effect.gen(function* () {
    const turns = yield* turnsOf(
      [
        run("1", "claude", 0, 10, { status: "failed" }),
        run("2", "codex", 11, null, { usageLimitContinuationOfRunId: "1" }),
        run("3", "codex", 12, null, { status: "queued" }),
      ],
      null,
    );
    assert.deepEqual(
      turns.map(({ threadId, instanceId, limited, tookOver, endedAt }) => [
        threadId,
        instanceId,
        limited,
        tookOver,
        endedAt === null,
      ]),
      [
        ["a", "claude", true, false, false],
        ["a", "codex", false, true, true],
      ],
    );
  }),
);

it.effect("tells when the work goes on if nobody can take over", () =>
  Effect.gen(function* () {
    const resetAt = "2026-01-01T13:00:00.000Z";
    const [turn] = yield* turnsOf([run("1", "claude", 0, 10, { status: "failed" })], {
      lastErrorClass: "usage_limit",
      latestRunId: "1",
      limitRecovery: { runId: "1", resetAt, autoResume: true },
    });
    assert.deepInclude(turn, { limited: true, tookOver: false, resumesAt: resetAt });
  }),
);
