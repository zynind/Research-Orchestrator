import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";

import { useEnvironments } from "../../state/environments";
import { ResearchAgents } from "../settings/ResearchSettingsPanel";
import { Button } from "../ui/button";

/** What a person without a signed-in agent sees first: choose an agent, install it, sign in. */
export function ResearchWelcome({
  environmentId,
  ready,
  onContinue,
}: {
  readonly environmentId: EnvironmentId;
  readonly ready: boolean;
  readonly onContinue: () => void;
}) {
  const { environments } = useEnvironments();
  const label =
    environments.find((entry) => entry.environmentId === environmentId)?.label ?? environmentId;
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6">
      <div className="space-y-2">
        <h2 className="text-lg font-semibold">
          <T>Welcome</T>
        </h2>
        <p className="text-sm text-muted-foreground">
          <T>
            Agents do the research with your own account. If you pay for Claude, ChatGPT, or Gemini,
            choose it below and sign in.
          </T>
        </p>
      </div>
      <ResearchAgents environmentId={environmentId} environmentLabel={label} />
      <Button className="self-start" disabled={!ready} onClick={onContinue}>
        <T>Continue</T>
      </Button>
    </div>
  );
}
