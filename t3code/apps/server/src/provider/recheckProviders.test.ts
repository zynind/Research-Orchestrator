import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import { recheckProviders } from "./recheckProviders.ts";

const provider = (driver: string, extra: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  ...extra,
});
const signedOut = { auth: { status: "unknown" } } as const;

const probed = (providers: ReadonlyArray<ServerProvider>, now: string) =>
  Effect.gen(function* () {
    const asked: string[] = [];
    yield* TestClock.setTime(Date.parse(now));
    yield* recheckProviders({
      getProviders: Effect.succeed(providers),
      refreshInstance: (instanceId) =>
        Effect.suspend(() => {
          asked.push(instanceId);
          return Effect.die("the probe crashed");
        }),
    });
    return asked;
  });

it.effect("probes again only what a workflow could use and did not work, even if one crashes", () =>
  Effect.gen(function* () {
    const providers = [
      provider("claudeAgent", { status: "error" }),
      provider("codex", signedOut),
      provider("antigravity", { enabled: false, ...signedOut }),
      provider("cursor", signedOut),
    ];
    assert.deepEqual(yield* probed(providers, "2026-01-01T00:05:00.000Z"), [
      "claudeAgent",
      "codex",
    ]);
    assert.deepEqual(yield* probed(providers, "2026-01-01T00:04:59.000Z"), []);
    assert.deepEqual(yield* probed([provider("codex")], "2026-01-02T00:00:00.000Z"), []);
  }),
);
