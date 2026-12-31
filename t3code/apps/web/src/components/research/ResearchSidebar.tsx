import { workflowRunState, type WorkflowRunNode } from "@t3tools/client-runtime/workflows";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { isElectron } from "../../env";
import { useNowAfterDeadlines } from "../../hooks/useDeadline";
import { SidebarChromeFooter, SidebarChromeHeader } from "../sidebar/SidebarChrome";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import {
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../ui/sidebar";
import { RenameInput } from "./RenameInput";
import { arrangeRuns, workAtHand } from "./research.logic";
import { RunCard } from "./RunCard";
import { useResearchActions } from "./useResearchActions";
import { useResearchEnvironmentId, useResearchRuns } from "./useResearchRuns";

export function ResearchSidebar() {
  const environmentId = useResearchEnvironmentId();
  return (
    <>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarContent>
        {environmentId === null ? null : <ResearchList environmentId={environmentId} />}
      </SidebarContent>
      <SidebarChromeFooter isElectron={isElectron} research />
    </>
  );
}

function ResearchList({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { run: openRun } = useSearch({ strict: false }) as { readonly run?: string };
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { nodes, error } = useResearchRuns(environmentId);
  const actions = useResearchActions(environmentId);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [shown, setShown] = useState({ working: true, snoozed: false, settled: false });
  const nowMs = useNowAfterDeadlines(
    Object.values(actions.entries).flatMap(({ snoozedUntil }) =>
      snoozedUntil === undefined ? [] : [Date.parse(snoozedUntil)],
    ),
  );
  const { active, ...arranged } = arrangeRuns(nodes, actions.entries, nowMs);
  const isWorking = (node: WorkflowRunNode) =>
    workAtHand(node.run, [], workflowRunState(node).tone === "working") !== null;
  const sections = {
    ...arranged,
    active: active.filter((node) => !isWorking(node)),
    working: active.filter(isWorking),
  };

  const open = (node?: WorkflowRunNode) => {
    if (isMobile) setOpenMobile(false);
    const left = nodes.find(({ run }) => run.runId === openRun);
    // What the open one did meanwhile was in view, unless it was just marked unread.
    if (left && left !== node && actions.entries[left.run.runId]?.seenAt !== "") {
      actions.markSeen(left);
    }
    if (node) actions.markSeen(node);
    void navigate({ to: "/research", search: node === undefined ? {} : { run: node.run.runId } });
  };
  const rows = (group: ReadonlyArray<WorkflowRunNode>) =>
    group.map((node) => {
      const { runId } = node.run;
      const active = runId === openRun;
      return (
        <SidebarMenuItem key={runId}>
          {renaming === runId ? (
            <div className="px-2 py-2.5">
              <RenameInput
                title={actions.titleOf(node)}
                onDone={(title) => {
                  setRenaming(null);
                  if (title !== null) actions.rename(node, title);
                }}
              />
            </div>
          ) : (
            <RunButton
              environmentId={environmentId}
              node={node}
              title={actions.titleOf(node)}
              active={active}
              pinned={actions.entries[runId]?.pinned === true}
              unread={actions.unread(node) && (!active || actions.entries[runId]?.seenAt === "")}
              onOpen={() => open(node)}
              onRename={() => setRenaming(runId)}
              onMenu={(position, source) =>
                void actions.showMenu(node, position, source, () => setRenaming(runId))
              }
            />
          )}
        </SidebarMenuItem>
      );
    });
  const shelf = (name: "working" | "snoozed" | "settled", label: string) => {
    const group = sections[name];
    if (group.length === 0) return null;
    const expanded = shown[name] || group.some(({ run }) => run.runId === openRun);
    return (
      <SidebarGroup>
        <CollapsibleSectionHeader
          expanded={expanded}
          onClick={() => setShown({ ...shown, [name]: !shown[name] })}
          accessory={<span className="font-normal tabular-nums">{group.length}</span>}
        >
          {label}
        </CollapsibleSectionHeader>
        {expanded ? <SidebarMenu aria-label={label}>{rows(group)}</SidebarMenu> : null}
      </SidebarGroup>
    );
  };

  return (
    <>
      <SidebarGroup>
        <SidebarMenu aria-label={gt`Research projects`}>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={openRun === undefined} onClick={() => open()}>
              <PlusIcon />
              <span>
                <T>New research</T>
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          {rows(sections.pinned)}
          {rows(sections.active)}
        </SidebarMenu>
        {error === null ? null : <p className="px-2 py-1 text-xs text-destructive">{error}</p>}
      </SidebarGroup>
      {shelf("working", gt({ context: "sidebar section" })`Working`)}
      {shelf("snoozed", gt({ context: "thread status" })`Snoozed`)}
      {shelf("settled", gt({ context: "thread status" })`Settled`)}
    </>
  );
}

function RunButton({
  environmentId,
  node,
  title,
  active,
  pinned,
  unread,
  onOpen,
  onRename,
  onMenu,
}: {
  readonly environmentId: EnvironmentId;
  readonly node: WorkflowRunNode;
  readonly title: string;
  readonly active: boolean;
  readonly pinned: boolean;
  readonly unread: boolean;
  readonly onOpen: () => void;
  readonly onRename: () => void;
  readonly onMenu: (
    position: { readonly x: number; readonly y: number },
    source: ReturnType<typeof contextMenuSourceOf>,
  ) => void;
}) {
  return (
    <SidebarMenuButton
      className="h-auto"
      isActive={active}
      onClick={onOpen}
      onDoubleClick={onRename}
      onContextMenu={(event) => {
        event.preventDefault();
        const source = contextMenuSourceOf(event);
        const box = event.currentTarget.getBoundingClientRect();
        onMenu(
          source === "keyboard"
            ? { x: box.left, y: box.bottom }
            : { x: event.clientX, y: event.clientY },
          source,
        );
      }}
    >
      <RunCard
        environmentId={environmentId}
        node={node}
        title={title}
        pinned={pinned}
        unread={unread}
      />
    </SidebarMenuButton>
  );
}
