import { useGT } from "gt-react";

import type { ResearchStage } from "./research.logic";

export function useStageLabels(): Record<ResearchStage, string> {
  const gt = useGT();
  return {
    plan: gt({ context: "research stage" })`Plan`,
    design: gt({ context: "research stage" })`Design`,
    experiments: gt({ context: "research stage" })`Experiments`,
    analysis: gt({ context: "research stage" })`Analysis`,
    paper: gt({ context: "research stage" })`Paper`,
  };
}
