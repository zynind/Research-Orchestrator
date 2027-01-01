import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { ArrowUpIcon, FolderIcon, HardDriveIcon, HouseIcon } from "lucide-react";
import { useState } from "react";

import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { browsePath, folderAbove } from "./research.logic";

const HOME = "~";
const DRIVES = Array.from({ length: 24 }, (_, index) => `${String.fromCharCode(67 + index)}:\\`);

/** Picks a folder on the server's computer; a browser's own picker never tells a page the path. */
export function FolderDialog({
  environmentId,
  start,
  onPick,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly start: string;
  readonly onPick: (folder: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [at, setAt] = useState(start.trim() || HOME);
  const listing = useEnvironmentQuery(
    filesystemEnvironment.browse({ environmentId, input: { partialPath: browsePath(at) } }),
  );
  const folder = listing.data?.parentPath ?? null;
  const above = folder === null ? null : folderAbove(folder);
  const folders = (listing.data?.entries ?? []).filter(({ name }) => !/^[.$]/.test(name));
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Choose a folder</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-1.5">
              <Button type="button" size="sm" variant="outline" onClick={() => setAt(HOME)}>
                <HouseIcon />
                <T context="the user's home folder">Home</T>
              </Button>
              {/* Only Windows has them, and each is asked. */}
              {(/^[a-z]:/i.test(folder ?? "") ? DRIVES : []).map((drive) => (
                <Drive key={drive} environmentId={environmentId} drive={drive} onOpen={setAt} />
              ))}
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Up one folder`}
                disabled={above === null}
                onClick={() => {
                  if (above !== null) setAt(above);
                }}
              >
                <ArrowUpIcon />
              </Button>
              <span className="min-w-0 break-all text-sm" aria-live="polite">
                {folder ?? at}
              </span>
            </div>
            <div className="h-72 overflow-y-auto rounded-md border">
              {listing.error !== null ? (
                <p role="alert" className="p-3 text-sm text-destructive">
                  <T>Could not open this folder. Check that the path exists.</T>
                </p>
              ) : folder === null ? (
                <p role="status" className="p-3 text-sm text-muted-foreground">
                  <T>Loading folders…</T>
                </p>
              ) : folders.length === 0 ? (
                <p className="p-3 text-sm text-muted-foreground">
                  <T>No folders inside.</T>
                </p>
              ) : (
                <ul className="p-1">
                  {folders.map((entry) => (
                    <li key={entry.fullPath}>
                      <button
                        type="button"
                        className="flex min-h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        onClick={() => setAt(entry.fullPath)}
                      >
                        <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                        <span className="truncate">{entry.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>
            <T>Cancel</T>
          </DialogClose>
          <Button
            type="button"
            disabled={folder === null}
            onClick={() => {
              if (folder !== null) onPick(folder);
            }}
          >
            <T>Select this folder</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** Shows only once the drive answers, since the server has no list of its drives. */
function Drive({
  environmentId,
  drive,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly drive: string;
  readonly onOpen: (drive: string) => void;
}) {
  const { data } = useEnvironmentQuery(
    filesystemEnvironment.browse({ environmentId, input: { partialPath: drive } }),
  );
  if (data === null) return null;
  return (
    <Button type="button" size="sm" variant="outline" onClick={() => onOpen(drive)}>
      <HardDriveIcon />
      {drive.slice(0, 2)}
    </Button>
  );
}
