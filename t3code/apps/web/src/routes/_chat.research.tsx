import { createFileRoute } from "@tanstack/react-router";

import { ResearchPage, type ResearchSearch } from "../components/research/ResearchPage";

const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

export const Route = createFileRoute("/_chat/research")({
  validateSearch: (raw: Record<string, unknown>): ResearchSearch => ({
    run: text(raw.run),
    folder: text(raw.folder),
    tab:
      raw.tab === "progress" ||
      raw.tab === "experiments" ||
      raw.tab === "paper" ||
      raw.tab === "documents"
        ? raw.tab
        : undefined,
    thread: text(raw.thread),
  }),
  component: ResearchPage,
});
