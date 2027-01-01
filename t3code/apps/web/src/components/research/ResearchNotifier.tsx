import { useNavigate, useSearch } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";

import { getClientSettings } from "../../hooks/useSettings";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
} from "../../threadNotifications";
import { toastManager } from "../ui/toast";
import { researchNews } from "./research.logic";
import { useResearchActions } from "./useResearchActions";
import { useResearchEnvironmentId, useResearchRuns } from "./useResearchRuns";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/** Tells the person when a study needs a decision, stops or finishes, wherever they are. */
export function ResearchNotifier() {
  const environmentId = useResearchEnvironmentId();
  return environmentId === null ? null : (
    <Notifier key={environmentId} environmentId={environmentId} />
  );
}

function Notifier({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { nodes, loading, error } = useResearchRuns(environmentId);
  const { titleOf } = useResearchActions(environmentId);
  const { run: openRun } = useSearch({ strict: false }) as { readonly run?: string };
  const news = loading || error !== null ? null : researchNews(nodes);
  // What was there when the app opened is shown by the list and is not news.
  const known = useRef<ReadonlySet<string> | null>(null);
  const shown = useRef(new Map<string, ReturnType<typeof toastManager.add>>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays sounds and shows notifications for runs that changed on the server
  useEffect(() => {
    if (news === null) return;
    const before = known.current;
    // A study that went on and pauses once more is news again.
    known.current = new Set(news.map(({ key }) => key));
    if (before === null) return;
    // A question that was answered, or a study that goes on, needs the person no more.
    for (const [key, toast] of shown.current) {
      if (news.some((each) => each.key === key)) continue;
      toastManager.close(toast);
      shown.current.delete(key);
    }
    for (const { key, runId, kind } of news) {
      if (before.has(key)) continue;
      const node = nodes.find(({ run }) => run.runId === runId);
      if (node === undefined) continue;
      const title = {
        decision: gt`Your decision is needed`,
        paused: gt`The research is paused`,
        finished: gt`The research is finished`,
        stopped: gt`The research has stopped`,
      }[kind];
      const { notificationMode } = getClientSettings();
      if (hasNotificationSound(notificationMode)) {
        void playNotificationSound(kind === "finished" ? "completion" : "input", () =>
          hasNotificationSound(getClientSettings().notificationMode),
        );
      }
      const show = () => void navigate({ to: "/research", search: { run: runId } });
      const focused = document.visibilityState === "visible" && document.hasFocus();
      if (!(focused && openRun === runId)) {
        // Stays until it is read, also for a person who was away.
        const toast: ReturnType<typeof toastManager.add> = toastManager.add({
          type: kind === "finished" ? "success" : "warning",
          title,
          description: titleOf(node),
          timeout: 0,
          data: { hideCopyButton: true },
          actionProps: {
            children: gt`Open`,
            onClick: () => {
              toastManager.close(toast);
              show();
            },
          },
        });
        shown.current.set(key, toast);
      }
      if (
        focused ||
        !hasDesktopNotifications(notificationMode) ||
        typeof Notification === "undefined" ||
        Notification.permission !== "granted"
      ) {
        continue;
      }
      try {
        const notification = new Notification(title, { body: titleOf(node), silent: true });
        notification.addEventListener("click", () => {
          notification.close();
          window.focus();
          show();
        });
      } catch {
        // Some browsers expose Notification but reject desktop presentation.
      }
    }
  });
  return null;
}
