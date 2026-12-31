import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";

import { useQuietThreadShells } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { chatsOf, studyTasks, type StudyTask } from "./research.logic";
import { useResearchActions } from "./useResearchActions";

const REFRESH_MS = 3_000;
const NONE: ReadonlyArray<StudyTask> = [];

/** What the Orchestrator of a study added to it. */
export function useStudyTasks(environmentId: EnvironmentId, runId: string, folder: string | null) {
  const chats = chatsOf(useResearchActions(environmentId).entries[runId]);
  const shells = useQuietThreadShells().filter(({ id }) => chats.includes(id));
  const query = useEnvironmentQuery(
    folder === null
      ? null
      : projectEnvironment.readFile({
          environmentId,
          input: { cwd: folder, relativePath: ".research/tasks.json", allowMissing: true },
        }),
  );
  const contents = query.data?.exists === false ? undefined : query.data?.contents;
  const tasks = contents === undefined ? NONE : studyTasks(contents);
  const active =
    shells.some(({ latestRun }) => latestRun != null && latestRun.completedAt === null) ||
    tasks.some(({ by, endedAt }) => by !== "workflow" && endedAt === null);
  const { refresh } = query;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the file while the Orchestrator or its agents work, which the server does not push
  useEffect(() => {
    refresh();
    if (!active) return;
    const timer = setInterval(refresh, REFRESH_MS);
    // What changed at the very end is read once more.
    return () => {
      clearInterval(timer);
      refresh();
    };
  }, [refresh, active]);
  return tasks;
}
