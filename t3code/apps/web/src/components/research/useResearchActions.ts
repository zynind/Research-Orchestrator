import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { WorkflowRunNode } from "@t3tools/client-runtime/workflows";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { WorkflowRunEntry } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { readLocalApi } from "../../localApi";
import { clientHostEnvironmentAtom } from "../../state/clientHostEnvironment";
import { useServerConfigs } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import { pickSnoozePreset, resolveSnoozePresets } from "../Sidebar.snooze";
import { joinMenuGroups } from "../threadActionMenu.logic";
import { toastManager } from "../ui/toast";
import { editNewResearch } from "./newResearchDraft";
import {
  chatsOf,
  dropRun,
  isSnoozed,
  isUnread,
  paperTitle,
  researchFolder,
  studyTitle,
} from "./research.logic";

type EntryChange = { readonly [K in keyof WorkflowRunEntry]?: WorkflowRunEntry[K] | undefined };

/** What a person does to a research run from its menu, in the list and in the page header. */
export function useResearchActions(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { run: openRun } = useSearch({ strict: false }) as { readonly run?: string };
  const saved = useEnvironmentSettings(environmentId, (settings) => settings.workflowRunEntries);
  // A dropped study stays where it was dropped while the server saves that.
  const [dropped, setDropped] = useState<{
    readonly before: typeof saved;
    readonly entries: typeof saved;
  } | null>(null);
  const entries = dropped?.before === saved ? dropped.entries : saved;
  const timestampFormat = useEnvironmentSettings(
    environmentId,
    (settings) => settings.timestampFormat,
  );
  const update = useUpdateEnvironmentSettings(environmentId);
  const canCancel = useAtomValue(serverEnvironment.cancelWorkflowRun.permissionAtom(environmentId));
  const canResume = useAtomValue(serverEnvironment.resumeWorkflowRun.permissionAtom(environmentId));
  const cancel = useAtomCommand(serverEnvironment.cancelWorkflowRun, { reportFailure: false });
  const resume = useAtomCommand(serverEnvironment.resumeWorkflowRun, { reportFailure: false });
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const readRun = useAtomQueryRunner(serverEnvironment.workflowRun, {
    reportFailure: false,
    refresh: true,
  });
  const readFile = useAtomQueryRunner(projectEnvironment.readFile, {
    reportFailure: false,
    refresh: true,
  });
  const isClientHost = useAtomValue(clientHostEnvironmentAtom(environmentId));
  const config = useServerConfigs().get(environmentId);
  const canOpenFolder = isClientHost && config?.availableEditors.includes("file-manager") === true;
  const failed = (title: string, cause: unknown) =>
    toastManager.add({
      type: "error",
      title,
      description: thrownErrorMessage(cause, m) ?? gt`An error occurred.`,
    });
  const { copyToClipboard } = useCopyToClipboard({
    onError: (error) => void failed(gt`Failed to copy path`, error),
  });

  const save = (runId: string, change: EntryChange, known?: WorkflowRunEntry) => {
    const next = Object.fromEntries(
      Object.entries({ ...(known ?? entries[runId]), ...change }).filter(
        ([, value]) => value !== undefined,
      ),
    ) as WorkflowRunEntry;
    update({
      workflowRunEntries: { [runId]: Object.keys(next).length === 0 ? null : next },
    });
  };
  const drop = (sections: Parameters<typeof dropRun>[0], movedId: string, overId: string) => {
    const workflowRunEntries = dropRun(sections, entries, movedId, overId);
    if (Object.keys(workflowRunEntries).length === 0) return;
    setDropped({ before: saved, entries: { ...entries, ...workflowRunEntries } });
    update({ workflowRunEntries }, { onFailed: () => setDropped(null) });
  };
  const titleOf = ({ run }: WorkflowRunNode) => entries[run.runId]?.title ?? run.title;
  const unread = (node: WorkflowRunNode) =>
    isUnread(node.run, entries[node.run.runId], node.questions.length > 0);
  const markSeen = (node: WorkflowRunNode) => {
    if (unread(node)) save(node.run.runId, { seenAt: new Date().toISOString() });
  };
  const rename = (node: WorkflowRunNode, title: string) => {
    const next = title.trim();
    if (next === "" || next === titleOf(node)) return;
    save(node.run.runId, { title: next === node.run.title ? undefined : next });
  };

  const addChat = (runId: string, threadId: string) =>
    save(runId, { chats: [threadId, ...chatsOf(entries[runId])], askThread: undefined });

  const removeChat = (runId: string, threadId: string) => {
    // The person was asked first, and the entry may have changed meanwhile.
    const now = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.settings;
    const known = now?.workflowRunEntries[runId] ?? entries[runId];
    const chats = chatsOf(known).filter((chat) => chat !== threadId);
    save(runId, { chats: chats.length === 0 ? undefined : chats, askThread: undefined }, known);
  };

  const detailOf = async (node: WorkflowRunNode) => {
    const detail = await readRun({ environmentId, input: { runId: node.run.runId } });
    if (detail._tag === "Failure") throw squashAtomCommandFailure(detail);
    return { ...detail.value, folder: researchFolder(detail.value.run, detail.value.steps) };
  };
  const withFolder = async (node: WorkflowRunNode, use: (folder: string) => unknown) => {
    const { folder } = await detailOf(node);
    if (folder === null) throw new Error(gt`This research has not read its project folder yet.`);
    await use(folder);
  };
  const regenerateTitle = async (node: WorkflowRunNode) => {
    const { folder, steps } = await detailOf(node);
    const paper =
      folder === null
        ? null
        : await readFile({
            environmentId,
            input: { cwd: folder, relativePath: "paper/main.tex", allowMissing: true },
          });
    const title =
      (paper?._tag === "Success" ? paperTitle(paper.value.contents) : null) ?? studyTitle(steps);
    if (title === null) throw new Error(gt`The agents have not given this study a title yet.`);
    save(node.run.runId, { title });
  };
  const confirmCancel = async (node: WorkflowRunNode) => {
    const confirmed = await (requestConfirmDialog(
      gt`Cancel ${{ title: titleOf(node) }}? Its agents stop and the run cannot be resumed.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    const result = await cancel({ environmentId, input: { runId: node.run.runId } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      throw squashAtomCommandFailure(result);
    }
  };
  const remove = (node: WorkflowRunNode) => {
    const { runId } = node.run;
    save(runId, { removed: true });
    if (openRun === runId) void navigate({ to: "/research", search: {} });
    toastManager.add({
      type: "success",
      title: gt`Removed from the list`,
      actionProps: { children: gt`Undo`, onClick: () => save(runId, { removed: undefined }) },
    });
  };

  const showMenu = async (
    node: WorkflowRunNode,
    position: { readonly x: number; readonly y: number },
    source: ContextMenuSource,
    onRename: () => void,
  ) => {
    const api = readLocalApi();
    if (!api) return;
    const { run } = node;
    const entry = entries[run.runId];
    const now = new Date();
    const presets = resolveSnoozePresets(now, timestampFormat, environmentId, m);
    const ended = run.endedAt !== null;
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        joinMenuGroups<string>([
          [
            entry?.pinned
              ? { id: "unpin", label: gt({ context: "verb, unpin the thread" })`Unpin` }
              : { id: "pin", label: gt({ context: "verb, pin the thread" })`Pin` },
            isSnoozed(entry, now.getTime())
              ? { id: "unsnooze", label: gt({ context: "verb, wake a snoozed thread" })`Wake` }
              : {
                  id: "snooze",
                  label: gt({ context: "verb, snooze the thread" })`Snooze`,
                  children: [
                    ...presets.map((preset) => ({
                      id: `snooze:${preset.id}`,
                      label: preset.label,
                      detail: preset.whenLabel,
                    })),
                    {
                      id: "snooze:custom",
                      label: gt`Custom…`,
                      separatorBefore: presets.length > 0,
                    },
                  ],
                },
            entry?.settled
              ? { id: "unsettle", label: gt({ context: "verb, un-settle the thread" })`Un-settle` }
              : {
                  id: "settle",
                  label: gt({ context: "verb, settle the thread" })`Settle`,
                  disabled: !ended,
                },
            ...(ended && !unread(node) ? [{ id: "mark-unread", label: gt`Mark unread` }] : []),
          ],
          [
            { id: "rename", label: gt`Rename` },
            { id: "regenerate-title", label: gt`Regenerate title` },
          ],
          [
            ...(canOpenFolder ? [{ id: "open-folder", label: gt`Open project folder` }] : []),
            { id: "copy-path", label: gt`Copy path` },
          ],
          [
            ...(run.status === "paused" && canResume
              ? [{ id: "resume", label: gt`Resume research` }]
              : []),
            ...(ended ? [{ id: "again", label: gt`Research this folder again` }] : []),
            ended
              ? { id: "remove", label: gt`Remove from list`, destructive: true }
              : {
                  id: "cancel",
                  label: gt`Cancel research…`,
                  destructive: true,
                  disabled: !canCancel,
                },
          ],
        ]),
        position,
        source,
      ),
    );
    if (clicked._tag === "Failure" || clicked.value === null) return;
    const action = clicked.value;
    try {
      if (action.startsWith("snooze:")) {
        const choice =
          action === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                presets,
                action.slice("snooze:".length),
                timestampFormat,
                environmentId,
                m,
              );
        if (choice) save(run.runId, { snoozedUntil: choice.snoozedUntil });
        return;
      }
      switch (action) {
        case "pin":
          return save(run.runId, { pinned: true, settled: undefined, snoozedUntil: undefined });
        case "unpin":
          return save(run.runId, { pinned: undefined });
        case "unsnooze":
          return save(run.runId, { snoozedUntil: undefined });
        case "settle":
          return save(run.runId, { settled: true, pinned: undefined, snoozedUntil: undefined });
        case "unsettle":
          return save(run.runId, { settled: undefined });
        case "mark-unread":
          return save(run.runId, { seenAt: "" });
        case "rename":
          return onRename();
        case "regenerate-title":
          return await regenerateTitle(node);
        case "open-folder":
          return await withFolder(node, async (cwd) => {
            const opened = await openInEditor({
              environmentId,
              input: { cwd, editor: "file-manager" },
            });
            if (opened._tag === "Failure") throw squashAtomCommandFailure(opened);
          });
        case "copy-path":
          return await withFolder(node, copyToClipboard);
        case "resume": {
          const resumed = await resume({ environmentId, input: { runId: run.runId } });
          if (resumed._tag === "Failure") failed(titleOf(node), squashAtomCommandFailure(resumed));
          return;
        }
        case "again":
          return await withFolder(node, (folder) => {
            editNewResearch({ folder });
            return navigate({ to: "/research" });
          });
        case "remove":
          return remove(node);
        case "cancel":
          return await confirmCancel(node);
      }
    } catch (cause) {
      failed(titleOf(node), cause);
    }
  };

  return { entries, titleOf, unread, markSeen, rename, drop, addChat, removeChat, showMenu };
}
