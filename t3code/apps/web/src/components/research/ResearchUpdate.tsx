import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ArrowUpCircleIcon, DownloadIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { isNewerRelease } from "./research.logic";

const REPOSITORY = "zynind/Research-Orchestrator";
const CHECK_MS = 60 * 60_000;

/** What scripts/package.ts writes into a zip. The app run from the repo has no such file. */
const Installed = Schema.Struct({ version: Schema.String, target: Schema.String });
const Release = Schema.Struct({ tag_name: Schema.String });

async function read<A>(url: string, schema: Schema.Codec<A, A>): Promise<A | null> {
  try {
    const response = await fetch(url, { cache: "no-cache" });
    return response.ok ? Schema.decodeUnknownSync(schema)(await response.json()) : null;
  } catch {
    // Offline, or not from a zip.
    return null;
  }
}

/** The release that is newer than this zip, or null. */
function useNewRelease() {
  const [found, setFound] = useState<{ version: string; url: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks GitHub for the newest release, which nothing pushes
  useEffect(() => {
    let left = false;
    const check = async () => {
      const installed = await read("/research-version.json", Installed);
      if (installed === null) return;
      const latest = await read(
        `https://api.github.com/repos/${REPOSITORY}/releases/latest`,
        Release,
      );
      if (left || latest === null || !isNewerRelease(latest.tag_name, installed.version)) return;
      setFound({
        version: latest.tag_name,
        url: `https://github.com/${REPOSITORY}/releases/download/${latest.tag_name}/Research-Orchestrator-${installed.target}.zip`,
      });
    };
    void check();
    const timer = setInterval(() => void check(), CHECK_MS);
    return () => {
      left = true;
      clearInterval(timer);
    };
  }, []);
  return found;
}

/** Tells the person once about each new version, and keeps a button for it in the sidebar. */
export function ResearchUpdate() {
  const gt = useGT();
  const release = useNewRelease();
  const [told, setTold] = useLocalStorage("research:update-told", "", Schema.String);
  const version = release?.version ?? "";
  const title = gt`Version ${{ version }} is available`;
  const steps = gt`Extract the zip, close this app, and open the new one. Your research and settings stay.`;
  const download = gt`Download`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows a notification when the check finds a version
  useEffect(() => {
    if (release === null || told === release.version) return;
    setTold(release.version);
    toastManager.add({
      type: "info",
      title,
      description: steps,
      timeout: 0,
      data: { hideCopyButton: true },
      actionProps: { children: download, onClick: () => window.open(release.url, "_self") },
    });
  }, [release, told, setTold, title, steps, download]);
  if (release === null) return null;
  return (
    <Popover>
      <PopoverTrigger
        render={<Button size="sm" variant="outline" className="mx-(--sidebar-row-content-inset)" />}
      >
        <ArrowUpCircleIcon />
        <T>Update available</T>
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" className="w-72">
        <div className="space-y-3">
          <PopoverTitle>{title}</PopoverTitle>
          <p className="text-sm text-muted-foreground">{steps}</p>
          <Button size="sm" render={<a href={release.url} />}>
            <DownloadIcon />
            {download}
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
