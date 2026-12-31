import { create } from "zustand";

export type ComputeKind = "local" | "ssh" | "colab";

const EMPTY = {
  folder: "",
  instructions: "",
  /** A start that failed after its instructions were saved must not save them again. */
  added: "",
  compute: "local" as ComputeKind,
  ssh: "",
  dir: "/workspace/research",
  language: "English",
  otherLanguage: "",
  checkpoints: true,
};

/** What the form for a new research holds, kept while the person visits Settings or another page. */
export const useNewResearchDraft = create(() => EMPTY);

export const editNewResearch = (change: Partial<typeof EMPTY>) =>
  useNewResearchDraft.setState(change);

export const clearNewResearch = () => useNewResearchDraft.setState(EMPTY, true);
