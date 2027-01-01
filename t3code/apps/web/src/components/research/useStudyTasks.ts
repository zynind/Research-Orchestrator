import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect } from "react";

import { useQuietThreadShells } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { addedWork, chatsOf, settleTasks, studyTasks, type StudyTask } from "./research.logic";
import { useResearchActions } from "./useResearchActions";

const REFRESH_MS = 3_000;
/** Another agent can add work from outside at any time. */
const IDLE_REFRESH_MS = 15_000;
const NONE: ReadonlyArray<StudyTask> = [];

/** The work that was added to a study, by its Orchestrator or from outside. */
export function useStudyTasks(environmentId: EnvironmentId, runId: string, folder: string | null) {
  const chats = chatsOf(useResearchActions(environmentId).entries[runId]);
  const threads = useQuietThreadShells();
  const query = useEnvironmentQuery(
    folder === null
      ? null
      : projectEnvironment.readFile({
          environmentId,
          input: { cwd: folder, relativePath: ".research/tasks.json", allowMissing: true },
        }),
  );
  const contents = query.data?.exists === false ? undefined : query.data?.contents;
  const tasks =
    contents === undefined
      ? NONE
      : settleTasks(
          studyTasks(contents),
          (threadId) => threads.find(({ id }) => id === threadId)?.latestRun?.completedAt ?? null,
        );
  const active =
    addedWork(tasks) !== null ||
    threads.some(
      ({ id, latestRun }) =>
        chats.includes(id) && latestRun != null && latestRun.completedAt === null,
    );
  const { refresh } = query;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the file, which the server does not push, and more often while the Orchestrator or its agents work
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, active ? REFRESH_MS : IDLE_REFRESH_MS);
    // What changed at the very end is read once more.
    return () => {
      clearInterval(timer);
      refresh();
    };
  }, [refresh, active]);
  return tasks;
}
