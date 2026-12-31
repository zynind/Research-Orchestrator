import { secondTick, toServerClock } from "@t3tools/client-runtime/clock";
import {
  formatWorkingDurationLabel,
  workingDurationShownMs,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react";
import { CircleDashedIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

/** Turns slowly, so that work under way does not look stuck. */
export function WorkingIcon() {
  return (
    <CircleDashedIcon
      aria-hidden
      className="size-3.5 shrink-0 animate-spin text-info-foreground motion-reduce:animate-none"
    />
  );
}

/** How long the work at hand takes so far. */
export function Elapsed({
  environmentId,
  since,
}: {
  readonly environmentId: EnvironmentId;
  readonly since: string;
}) {
  const m = useMessages();
  const read = () =>
    workingDurationShownMs(
      toServerClock(environmentId, secondTick.getSnapshot()) - Date.parse(since),
    );
  const shown = useSyncExternalStore(secondTick.subscribe, read, read);
  return (
    <span aria-hidden className="tabular-nums">
      {formatWorkingDurationLabel(shown, m)}
    </span>
  );
}
