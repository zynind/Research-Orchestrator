import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

export function useAgentProviders(environmentId: EnvironmentId) {
  return useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
}

/** The mark of the provider an agent works with, or nothing while that is unknown. */
export function AgentIcon({
  environmentId,
  instanceId,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: string | null;
}) {
  const provider = useAgentProviders(environmentId).find(
    (candidate) => candidate.instanceId === instanceId,
  );
  return provider === undefined ? null : (
    <ProviderInstanceIcon
      driverKind={provider.driver}
      displayName={provider.displayName ?? provider.instanceId}
      accentColor={provider.accentColor}
      size="compact"
    />
  );
}
