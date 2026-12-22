import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CodeXmlIcon, FlaskConicalIcon } from "lucide-react";

import { useSidebarMobile } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { useNavigateToMainApp } from "./mainAppLocation";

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
      </Toggle>
    </ToggleGroup>
  );
}
