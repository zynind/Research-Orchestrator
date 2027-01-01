import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { Fragment, useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import {
  experimentName,
  metricNumbers,
  readableName,
  type ResearchExperiment,
} from "./research.logic";
import { WorkingIcon } from "./Working";

const SHOWN_NUMBERS = 3;
const LOG_LINES = 20;
/** How often the log and the time of a running experiment are read again. */
const REFRESH_MS = 15_000;

/** A file of an experiment's run, read again as it goes and when it ends. */
function useRunFile(
  environmentId: EnvironmentId,
  folder: string | null,
  experiment: ResearchExperiment,
  file: string,
  wanted: boolean,
) {
  const query = useEnvironmentQuery(
    folder === null || !wanted
      ? null
      : projectEnvironment.readFile({
          environmentId,
          input: {
            cwd: folder,
            relativePath: `.research/runs/${experiment.id}/${file}`,
            allowMissing: true,
          },
        }),
  );
  const { refresh } = query;
  const { state } = experiment;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the file of a running experiment, which the server does not push
  useEffect(() => {
    refresh();
    if (state !== "running") return;
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh, state]);
  return query.data === null || query.data.exists === false ? null : query.data.contents;
}

function numbersIn(contents: string | null) {
  if (contents === null) return [];
  try {
    return metricNumbers(JSON.parse(contents));
  } catch {
    // An experiment under way may be writing it.
    return [];
  }
}

const shortNumber = new Intl.NumberFormat("en", { maximumSignificantDigits: 4 });

export function Experiments({
  environmentId,
  folder,
  experiments,
}: {
  readonly environmentId: EnvironmentId;
  readonly folder: string | null;
  readonly experiments: ReadonlyArray<ResearchExperiment>;
}) {
  const gt = useGT();
  if (experiments.length === 0) {
    return (
      <p role="status" className="p-6 text-sm text-muted-foreground">
        <T>No experiments yet.</T>
      </p>
    );
  }
  return (
    <div className="px-3 py-3">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{gt`Experiment`}</TableHead>
            <TableHead>{gt`Status`}</TableHead>
            <TableHead>{gt`Duration`}</TableHead>
            <TableHead>{gt`Results`}</TableHead>
            <TableHead>{gt`Purpose`}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {experiments.map((experiment) => (
            <ExperimentRow
              key={experiment.id}
              environmentId={environmentId}
              folder={folder}
              experiment={experiment}
            />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function ExperimentRow({
  environmentId,
  folder,
  experiment,
}: {
  readonly environmentId: EnvironmentId;
  readonly folder: string | null;
  readonly experiment: ResearchExperiment;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const running = experiment.state === "running";
  const planned = experiment.state === "planned";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the clock behind a running experiment's elapsed time
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), REFRESH_MS);
    return () => clearInterval(timer);
  }, [running]);
  const succeeded = experiment.state === "succeeded";
  // Numbers of a run that has not succeeded are not results.
  const contents = useRunFile(environmentId, folder, experiment, "metrics.json", succeeded);
  const numbers = succeeded ? numbersIn(contents) : [];
  const states: Record<ResearchExperiment["state"], string> = {
    planned: gt({ context: "experiment state" })`Planned`,
    running: gt({ context: "experiment state" })`Running`,
    succeeded: gt({ context: "experiment state" })`Succeeded`,
    failed: gt({ context: "experiment state" })`Failed`,
    lost: gt({ context: "experiment state" })`Interrupted`,
    stopped: gt({ context: "experiment state" })`Interrupted`,
  };
  const elapsed =
    experiment.startedAt === null || (experiment.endedAt === null && !running)
      ? null
      : Math.max(
          0,
          (experiment.endedAt === null ? now : Date.parse(experiment.endedAt)) -
            Date.parse(experiment.startedAt),
        );
  return (
    <Fragment>
      <TableRow>
        <TableCell className="align-top">
          <button
            type="button"
            aria-expanded={open}
            className="flex cursor-pointer items-center gap-1"
            onClick={() => setOpen(!open)}
          >
            <ChevronRightIcon aria-hidden className={cn("size-4", open && "rotate-90")} />
            <span>{experimentName(experiment.id)}</span>
          </button>
        </TableCell>
        <TableCell className="align-top">
          <span
            className={cn(
              "flex items-center gap-1.5",
              experiment.state === "failed" && "text-destructive-foreground",
              experiment.state === "succeeded" && "text-success-foreground",
              running && "text-info-foreground",
              planned && "text-muted-foreground",
            )}
          >
            {running ? <WorkingIcon /> : null}
            {states[experiment.state]}
          </span>
        </TableCell>
        <TableCell className="align-top">
          {elapsed === null ? "" : formatDuration(elapsed, m)}
          {experiment.maxHours === null || !(running || planned) ? null : (
            <span className="block text-xs text-muted-foreground">
              {gt`limit ${{ hours: experiment.maxHours }} h`}
            </span>
          )}
        </TableCell>
        <TableCell className="align-top">
          {numbers.slice(0, SHOWN_NUMBERS).map(([name, value]) => (
            <span key={name} className="flex justify-between gap-4 text-xs">
              <span className="text-muted-foreground">{readableName(name)}</span>
              <span className="tabular-nums">{shortNumber.format(value)}</span>
            </span>
          ))}
          {numbers.length <= SHOWN_NUMBERS ? null : (
            <span className="text-xs text-muted-foreground">
              {gt`${{ more: numbers.length - SHOWN_NUMBERS }} more`}
            </span>
          )}
        </TableCell>
        <TableCell className="min-w-64 align-top whitespace-normal">
          <span className={cn("max-w-4xl", open ? "block" : "line-clamp-2")}>
            {experiment.purpose}
          </span>
        </TableCell>
      </TableRow>
      {open && !planned ? (
        <TableRow>
          <TableCell colSpan={5} className="whitespace-normal">
            <ExperimentDetail
              environmentId={environmentId}
              folder={folder}
              experiment={experiment}
              numbers={numbers}
            />
          </TableCell>
        </TableRow>
      ) : null}
    </Fragment>
  );
}

function ExperimentDetail({
  environmentId,
  folder,
  experiment,
  numbers,
}: {
  readonly environmentId: EnvironmentId;
  readonly folder: string | null;
  readonly experiment: ResearchExperiment;
  readonly numbers: ReadonlyArray<readonly [string, number]>;
}) {
  const log = useRunFile(environmentId, folder, experiment, "log.txt", experiment.detail === "");
  // A failure already carries the end of its log.
  const end = experiment.detail || (log ?? "").trimEnd().split("\n").slice(-LOG_LINES).join("\n");
  return (
    <div className="space-y-4 ps-5 text-xs">
      {numbers.length === 0 ? null : (
        <dl className="grid max-w-xl grid-cols-[1fr_auto] gap-x-6 gap-y-1">
          {numbers.map(([name, value]) => (
            <Fragment key={name}>
              <dt className="wrap-anywhere text-muted-foreground">{readableName(name)}</dt>
              <dd className="text-end tabular-nums">{value}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {end === "" ? (
        <p className="text-muted-foreground">
          <T>No log yet.</T>
        </p>
      ) : (
        <pre className="max-h-80 overflow-auto rounded-md border p-3 font-mono whitespace-pre-wrap">
          {end}
        </pre>
      )}
    </div>
  );
}
