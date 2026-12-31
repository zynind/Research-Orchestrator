import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { withInstruction } from "./research.logic";

const relativePath = ".research/instructions.md";

/** Adds to what the person asks of the agents, which each reads when its turn starts. */
export function useAddInstruction(environmentId: EnvironmentId) {
  const read = useAtomQueryRunner(projectEnvironment.readFile, {
    reportFailure: false,
    refresh: true,
  });
  const write = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  return async (cwd: string, text: string): Promise<void> => {
    const known = await read({ environmentId, input: { cwd, relativePath, allowMissing: true } });
    if (known._tag === "Failure") throw squashAtomCommandFailure(known);
    const written = await write({
      environmentId,
      input: { cwd, relativePath, contents: withInstruction(known.value.contents, text) },
    });
    if (written._tag === "Failure") throw squashAtomCommandFailure(written);
  };
}
