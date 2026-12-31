import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { autoRouteChain, isSameModel, pickRoute } from "@t3tools/shared/usageLimits";
import { T } from "gt-react";
import { CheckIcon } from "lucide-react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import type { ProviderInstanceEntry } from "../../providerInstances";
import type { ModelEsque } from "./providerIconUtils";

const firstWithUsage = (
  chain: ReadonlyArray<ModelSelection>,
  entries: ReadonlyArray<ProviderInstanceEntry>,
  settings: ServerSettings,
) =>
  pickRoute({
    chain,
    providers: entries.map((entry) => entry.snapshot),
    now: Date.now(),
    settings,
  });

/** Picks the first auto-route model with usage left. On while the thread's model is one of them. */
export function AutoRouteOption(props: {
  environmentId: EnvironmentId;
  selection: Pick<ModelSelection, "instanceId" | "model">;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  modelOptionsByInstance: ReadonlyMap<ModelSelection["instanceId"], ReadonlyArray<ModelEsque>>;
  disabled: boolean;
  onSelect: (selection: ModelSelection) => void;
}) {
  const settings = useEnvironmentSettings(props.environmentId);
  const chain = autoRouteChain(settings);
  const first = chain[0];
  if (first === undefined) return null;
  const active = chain.some((entry) => isSameModel(entry, props.selection));
  const names = chain.map(
    (entry) =>
      props.modelOptionsByInstance
        .get(entry.instanceId)
        ?.find((option) => option.slug === entry.model)?.name ?? entry.model,
  );
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={props.disabled}
      className="flex min-h-9 w-full items-center gap-3 border-t px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
      onClick={() => {
        // Moving a thread that already routes would drop its cache for nothing.
        if (active) return;
        props.onSelect(firstWithUsage(chain, props.instanceEntries, settings) ?? first);
      }}
    >
      <span className="shrink-0">
        <T>Auto route</T>
      </span>
      <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">
        {names.join(", ")}
      </span>
      {active ? <CheckIcon className="size-4 shrink-0" aria-hidden="true" /> : null}
    </button>
  );
}
