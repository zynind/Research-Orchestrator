import { minuteTick } from "@t3tools/client-runtime/clock";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CodeXmlIcon, FlaskConicalIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { arrangeRuns } from "../research/research.logic";
import { useResearchActions } from "../research/useResearchActions";
import { useResearchEnvironmentId, useResearchRuns } from "../research/useResearchRuns";
import { useSidebarMobile } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { useNavigateToMainApp } from "./mainAppLocation";

/** Marks the switch while a study has news, which its list shows once it is open. */
function ResearchDot() {
  const environmentId = useResearchEnvironmentId();
  return environmentId === null ? null : <UnreadDot environmentId={environmentId} />;
}

function UnreadDot({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { nodes } = useResearchRuns(environmentId);
  const now = Date.parse(`${useSyncExternalStore(minuteTick.subscribe, minuteTick.getSnapshot)}Z`);
  const { entries, unread } = useResearchActions(environmentId);
  const { pinned, active } = arrangeRuns(nodes, entries, now);
  return [...pinned, ...active].some(unread) ? (
    <span
      role="img"
      aria-label={gt({ context: "research with news" })`Unread`}
      className="size-2 shrink-0 rounded-full bg-primary"
    />
  ) : null;
}

/** Switches between the threads and the research runs, on servers that have workflows on. */
export function SidebarModeSwitch({ research }: { readonly research: boolean }) {
  const gt = useGT();
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const available = useWorkflowEnvironmentIds().length > 0;
  if (!available && !research) return null;
  return (
    <ToggleGroup
      aria-label={gt`Mode`}
      className="w-full *:flex-1"
      value={[research ? "research" : "code"]}
      onValueChange={(next) => {
        const mode = next[0];
        if (mode === undefined || (mode === "research") === research) return;
        if (isMobile) setOpenMobile(false);
        void (mode === "research" ? navigate({ to: "/research" }) : navigateToMainApp());
      }}
    >
      <Toggle value="code">
        <CodeXmlIcon />
        <T context="app mode for coding">Code</T>
      </Toggle>
      <Toggle value="research">
        <FlaskConicalIcon />
        <T context="app mode for research projects">Research</T>
        {research ? null : <ResearchDot />}
      </Toggle>
    </ToggleGroup>
  );
}
