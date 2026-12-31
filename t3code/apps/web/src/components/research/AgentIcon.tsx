import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ServerProvider } from "@t3tools/contracts/server";

import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

export function useAgentProviders(environmentId: EnvironmentId) {
  return useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
}

/** What a person calls the agent. A provider set up by the app itself has no name of its own. */
export const agentName = (
  provider: Pick<ServerProvider, "displayName" | "driver" | "instanceId">,
): string => provider.displayName ?? PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.instanceId;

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
      displayName={agentName(provider)}
      accentColor={provider.accentColor}
      size="compact"
    />
  );
}
