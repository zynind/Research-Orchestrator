import { WORKFLOW_DRIVERS } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import type * as ProviderRegistry from "./ProviderRegistry.ts";

/** A provider that still does not work is probed again no sooner than this. */
const RECHECK_AFTER_MS = 5 * 60_000;
const PROBE_TIMEOUT = Duration.seconds(30);

/**
 * The providers, after probing again those a workflow could use but that did not work when last
 * looked at. Nothing else notices that a person has since repaired or signed in to one.
 */
export const recheckProviders = Effect.fn("recheckProviders")(function* (
  registry: Pick<ProviderRegistry.ProviderRegistry["Service"], "getProviders" | "refreshInstance">,
) {
  const providers = yield* registry.getProviders;
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  const broken = providers.filter(
    (provider) =>
      WORKFLOW_DRIVERS.includes(provider.driver) &&
      provider.enabled &&
      (!provider.installed ||
        provider.status === "error" ||
        provider.auth.status !== "authenticated") &&
      now - Date.parse(provider.checkedAt) >= RECHECK_AFTER_MS,
  );
  if (broken.length === 0) return providers;
  yield* Effect.forEach(
    broken,
    ({ instanceId }) =>
      registry.refreshInstance(instanceId).pipe(
        Effect.timeoutOption(PROBE_TIMEOUT),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not check a provider again", { instanceId, cause }),
        ),
      ),
    { concurrency: "unbounded", discard: true },
  );
  return yield* registry.getProviders;
});
