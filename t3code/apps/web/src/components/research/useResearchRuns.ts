import { allWorkflowRunNodes, groupWorkflowRuns } from "@t3tools/client-runtime/workflows";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { RESEARCH_WORKFLOW } from "./research.logic";

/**
 * The server research runs on: this one when it has workflows, else the first that has. While none
 * is connected it stays this one, so a dropped connection does not empty the page.
 */
export function useResearchEnvironmentId(): EnvironmentId | null {
  const primary = usePrimaryEnvironmentId();
  const ids = useWorkflowEnvironmentIds();
  return ids.find((id) => id === primary) ?? ids[0] ?? primary;
}

/** Research runs, newest first. `installed` is false when the server has no research workflow. */
export function useResearchRuns(environmentId: EnvironmentId | null) {
  const live = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.workflowsLive({ environmentId, input: {} }),
  );
  const { data } = live;
  const nodes =
    data === null
      ? []
      : allWorkflowRunNodes(groupWorkflowRuns(data.workflows, data.runs, data.questions))
          .filter(({ run }) => run.workflow === RESEARCH_WORKFLOW)
          .sort((left, right) => right.run.startedAt.localeCompare(left.run.startedAt));
  return {
    nodes,
    loading: data === null && live.error === null,
    error: live.error,
    installed: data?.workflows.some(({ name }) => name === RESEARCH_WORKFLOW) ?? false,
  };
}
