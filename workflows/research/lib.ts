import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { cpus, homedir, platform, totalmem } from "node:os";
import { dirname, extname, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export type Compute =
  | { readonly kind: "local" }
  | { readonly kind: "ssh"; readonly command: ReadonlyArray<string>; readonly dir: string }
  | { readonly kind: "colab" };
export type Experiment = {
  readonly id: string;
  readonly command: string;
  readonly maxHours: number;
};
export type RunState = {
  readonly status: "running" | "succeeded" | "failed" | "lost";
  readonly detail: string;
  /** The SHA-256 of the metrics a successful run wrote, so that a later edit shows. */
  readonly metrics?: string;
};

/** A run without a heartbeat for this long died with its machine or its session. */
const LOST_MS = 180_000;
const LOG_TAIL = 4_000;
/** A computer that wakes from sleep needs this long until a run that is alive says so again. */
const WAKE_MS = 20_000;
/** With less free space an experiment fails halfway, and the app can no longer save its own state. */
const FREE_BYTES = 1e9;
/** How many looks in a row a remote machine may not answer, which takes over an hour, before the study pauses. */
const UNREACHABLE = 30;
/** A copy to or from a remote machine that moves nothing for this long has lost its connection. */
const STALLED_MS = 180_000;
/** How long a running experiment may take to notice that it has to stop. */
const STOP_MS = 4_000;

const here = dirname(fileURLToPath(import.meta.url));
export const memory = (project: string, ...rest: ReadonlyArray<string>) =>
  join(project, ".research", ...rest);
const runDir = (project: string, id: string) => memory(project, "runs", id);
const readJson = (path: string) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};
/** The end of a file, without reading the rest: a log can be larger than memory. */
const tail = (path: string) => {
  if (!existsSync(path)) return "";
  const file = openSync(path, "r");
  try {
    const { size } = fstatSync(file);
    const end = Buffer.alloc(Math.min(size, 4 * LOG_TAIL));
    readSync(file, end, 0, end.length, size - end.length);
    return end.toString("utf8").slice(-LOG_TAIL);
  } finally {
    closeSync(file);
  }
};

export function exec(
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd?: string; readonly timeoutMs?: number } = {},
): Promise<{ readonly code: number; readonly output: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      windowsHide: true,
      timeout: options.timeoutMs ?? 120_000,
      env: { ...process.env, PYTHONUTF8: "1" },
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => resolve({ code: -1, output: String(error) }));
    child.on("close", (code) => resolve({ code: code ?? -1, output }));
  });
}

/** Streams `from`'s stdout into `to`'s stdin; fails with both programs' errors. */
function pipe(
  from: readonly [string, ReadonlyArray<string>],
  to: readonly [string, ReadonlyArray<string>],
  cwd: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const source = spawn(from[0], from[1], { cwd, windowsHide: true });
    const sink = spawn(to[0], to[1], { cwd, windowsHide: true });
    let errors = "";
    for (const child of [source, sink]) {
      child.stderr.on("data", (chunk) => (errors += chunk));
      child.on("error", reject);
    }
    let last = Date.now();
    source.stdout.on("data", () => (last = Date.now()));
    source.stdout.pipe(sink.stdin);
    sink.stdin.on("error", () => {});
    sink.stdin.on("drain", () => (last = Date.now()));
    const watch = setInterval(() => {
      if (Date.now() - last < STALLED_MS) return;
      errors += "\nThe connection stalled.";
      source.kill();
      sink.kill();
    }, 5_000);
    const code = (child: typeof source) =>
      new Promise<number>((done) => child.on("close", (value) => done(value ?? -1)));
    void Promise.all([code(source), code(sink)]).then((codes) => {
      clearInterval(watch);
      if (codes.every((value) => value === 0)) resolve();
      else reject(new Error(errors.slice(-2_000)));
    });
  });
}

// ---------------------------------------------------------------- shared memory

type Entry = {
  readonly key: string;
  readonly stage: string;
  readonly summary: string;
  readonly decisions: ReadonlyArray<string>;
  readonly next: string;
};

/** What the person asked for, oldest first. The app adds to this file, also while research runs. */
export function instructions(project: string): string {
  const file = memory(project, "instructions.md");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

/**
 * The entries that still stand: a fix or revision submits the whole work again, and a review tells
 * of the work as it was, so only the last of each is worth reading. log.json keeps them all.
 */
function current<A extends Entry>(entries: ReadonlyArray<A>): ReadonlyArray<A> {
  const subject = ({ key }: Entry) => {
    const [, work = key, review] = /^(.+?)(?:\/(review)|\/fix|\/revise)\/\d+$/.exec(key) ?? [];
    return `${work}${review ? "/review" : ""}`;
  };
  const last = new Map(entries.map((entry) => [subject(entry), entry]));
  return entries.filter((entry) => last.get(subject(entry)) === entry);
}

/** What the person's Orchestrator had done beside the workflow, so that the agents know of it. */
function orchestrated(project: string): ReadonlyArray<string> {
  const tasks: ReadonlyArray<{ id: string; stage: string; title: string; by: string; endedAt: string | null; answer?: string }> =
    readJson(memory(project, "tasks.json")) ?? [];
  const lines = tasks
    .filter(({ by }) => by !== "workflow")
    .map(({ id, stage, title, endedAt, answer }) => `- [${stage}] ${title} (${id}): ${endedAt === null ? "at work" : (answer ?? "done").replace(/\s+/g, " ").slice(0, 600)}`);
  return lines.length > 0 ? ["## Extra work of the Orchestrator", "", ...lines, ""] : [];
}

/** Adds one entry to the shared memory. The same key replaces its entry, so a retry is safe. */
export function remember(project: string, entry: Entry): void {
  const file = memory(project, "log.json");
  const entries: ReadonlyArray<Entry & { readonly at: string }> = readJson(file) ?? [];
  const next = [
    ...entries.filter((other) => other.key !== entry.key),
    { ...entry, at: new Date().toISOString() },
  ];
  writeFileSync(file, JSON.stringify(next, null, 2));
  const standing = current(next);
  const asked = instructions(project);
  writeFileSync(
    memory(project, "STATE.md"),
    [
      "# Research state",
      "",
      "Written by the coordinator. Agents read it and do not edit it.",
      "",
      ...(asked ? ["## Instructions from the person", "", asked, ""] : []),
      ...orchestrated(project),
      "## Next",
      "",
      entry.next,
      "",
      "## Decisions",
      "",
      ...standing.flatMap((item) => item.decisions.map((decision) => `- [${item.stage}] ${decision}`)),
      "",
      "## Done",
      "",
      ...standing.flatMap((item) => [`### ${item.stage} (${item.at})`, "", item.summary, ""]),
    ].join("\n"),
  );
}

/** Whether the shared memory holds this work already. */
export const remembered = (project: string, key: string): boolean =>
  (readJson(memory(project, "log.json")) ?? []).some((entry: Entry) => entry.key === key);

/** Whether the paper is written or its writer is at work, which begins with the outline. */
export const paperBegun = (project: string): boolean =>
  remembered(project, "paper") || existsSync(memory(project, "outline.md"));

const SKIPPED = new Set([".git", ".research", ".venv", "node_modules", "__pycache__"]);
const sha256 = (content: string | Buffer) => createHash("sha256").update(content).digest("hex");

function filesIn(root: string, folder = root): ReadonlyArray<string> {
  const entries = readdirSync(folder, { withFileTypes: true });
  // A Python environment, whatever its name: thousands of files that nobody here wrote.
  if (entries.some(({ name }) => name === "pyvenv.cfg" || name === "conda-meta")) return [];
  return entries.flatMap((entry) => {
    if (SKIPPED.has(entry.name)) return [];
    const path = join(folder, entry.name);
    // A link to a folder is not followed, and one to nothing is no file.
    if (entry.isSymbolicLink() && !statSync(path, { throwIfNoEntry: false })?.isFile()) return [];
    return entry.isDirectory() ? filesIn(root, path) : [relative(root, path)];
  });
}

/**
 * Moves what an earlier research left in the folder to .research/archive, so that none of its
 * results count for this one. What the person asked for stays.
 */
async function archive(project: string): Promise<void> {
  const log: ReadonlyArray<Entry> | null = readJson(memory(project, "log.json"));
  const runs = memory(project, "runs");
  if (log === null && (!existsSync(runs) || readdirSync(runs).length === 0)) return;
  const target = memory(project, "archive", new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(target, { recursive: true });
  // A paper folder that no agent wrote is the person's own template.
  const paper = log?.some(({ key }) => key === "paper") ? [join(project, "paper")] : [];
  if (paper.length === 0) {
    // In the person's own paper folder, only what the agents put there goes.
    const listed = readJson(memory(project, "analysis", "figures.json"));
    for (const name of ["numbers.tex", ...(Array.isArray(listed) ? listed : []).map(({ file } = {} as any) => slashes(String(file)).replace(/^(?:\.\/)?paper\//, ""))]) {
      const from = join(project, "paper", name);
      if (name.includes("..") || !existsSync(from)) continue;
      mkdirSync(dirname(join(target, "paper", name)), { recursive: true });
      renameSync(from, join(target, "paper", name));
    }
  }
  // The log goes last: while it is there, a move that was interrupted starts again.
  const left = readdirSync(memory(project))
    .filter((name) => !["archive", "instructions.md", "log.json"].includes(name))
    .map((name) => memory(project, name));
  for (const path of [...paper, ...left, memory(project, "log.json")]) {
    if (!existsSync(path)) continue;
    for (let attempt = 1; ; attempt++) {
      try {
        renameSync(path, join(target, path.split(/[\\/]/).at(-1)!));
        break;
      } catch (error) {
        if (attempt === 15)
          throw new Error(`Another program still uses ${path}. Close it, then resume.`, { cause: error });
        await sleep(2_000);
      }
    }
  }
}

/** Lists the inputs, converts documents to Markdown and records what this machine can run. */
export async function intake(
  project: string,
  compute: Compute = { kind: "local" },
): Promise<{ readonly documents: ReadonlyArray<string>; readonly files: number }> {
  if (!existsSync(project)) throw new Error(`Folder not found: ${project}`);
  await stopAll(project, { kind: "local" });
  if (compute.kind === "ssh" && existsSync(memory(project, "study.json"))) await stopAll(project, compute);
  await archive(project);
  mkdirSync(memory(project, "sources"), { recursive: true });
  if (!existsSync(memory(project, "study.json"))) {
    const name = project.split(/[\\/]/).filter(Boolean).at(-1)!.replace(/[^A-Za-z0-9_-]+/g, "-");
    const id = `${name}-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`;
    writeFileSync(memory(project, "study.json"), JSON.stringify({ id }));
  }
  mkdirSync(memory(project, "runs"), { recursive: true });
  const files = filesIn(project);
  const documents: string[] = [];
  if (instructions(project)) documents.push(relative(project, memory(project, "instructions.md")));
  for (const file of files) {
    const type = extname(file).toLowerCase();
    if ([".md", ".txt", ".tex"].includes(type)) documents.push(file);
    if (type !== ".docx" && type !== ".pdf") continue;
    const target = memory(project, "sources", `${file.replace(/[\\/]/g, "-")}.md`);
    const converted = await exec(
      "uvx",
      ["--from", "markitdown[docx,pdf]", "markitdown", join(project, file), "-o", target],
      { timeoutMs: 600_000 },
    );
    if (converted.code !== 0)
      throw new Error(`Could not read ${file}: ${converted.output.slice(-500)}`);
    documents.push(relative(project, target));
  }
  if (documents.length === 0)
    throw new Error("The folder holds no research plan (.md, .txt, .tex, .docx or .pdf), and no instructions were given.");
  const gpu = await exec("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader"], { timeoutMs: 10_000 });
  const disk = statfsSync(project);
  writeFileSync(
    memory(project, "environment.json"),
    JSON.stringify(
      {
        platform: platform(),
        cpu: cpus()[0]?.model,
        threads: cpus().length,
        memoryGb: Math.round(totalmem() / 1e9),
        freeDiskGb: Math.round((disk.bavail * disk.bsize) / 1e9),
        nvidiaGpu: gpu.code === 0 ? gpu.output.trim() : null,
      },
      null,
      2,
    ),
  );
  writeFileSync(
    memory(project, "files.txt"),
    files.map((file) => `${statSync(join(project, file)).size}\t${file}`).join("\n"),
  );
  return { documents, files: files.length };
}

// ---------------------------------------------------------------- experiments

const posix = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** Every study has its own folder on the remote machine, so it never meets another's results. */
function remoteRoot(project: string, compute: Extract<Compute, { kind: "ssh" }>): string {
  const id = readJson(memory(project, "study.json"))?.id;
  return posix(id ? `${compute.dir.replace(/\/+$/, "")}/${id}` : compute.dir);
}

/**
 * Checks that experiments can run on the remote machine and adds what it offers to
 * environment.json, so that the design is sized for it. Returns what is wrong.
 */
export async function probe(project: string, compute: Compute): Promise<ReadonlyArray<string>> {
  if (compute.kind !== "ssh") return [];
  const root = remoteRoot(project, compute);
  const [command, args] = remote(
    compute,
    [
      `mkdir -p ${root} && touch ${root}/.probe && rm ${root}/.probe && echo "@@writable yes"`,
      `echo "@@system $(uname -srm)"`,
      `echo "@@threads $(nproc 2>/dev/null)"`,
      `echo "@@memoryGb $(awk '/MemTotal/{printf "%d", $2/1e6}' /proc/meminfo 2>/dev/null)"`,
      `echo "@@freeDiskGb $(df -Pk ${root} 2>/dev/null | awk 'NR==2{printf "%d", $4/1e6}')"`,
      `echo "@@nvidiaGpu $(nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>/dev/null | paste -sd ';' -)"`,
      `echo "@@python $(python3 --version 2>/dev/null)"`,
      `echo "@@uv $(command -v uv)"`,
      `echo "@@tar $(command -v tar)"`,
    ].join("; "),
  );
  const { code, output } = await exec(command, args, { timeoutMs: 60_000 });
  const found = Object.fromEntries(
    [...output.matchAll(/^@@(\w+) ?(.*)$/gm)].map((match) => [match[1]!, match[2]!.trim() || null]),
  );
  if (!("system" in found))
    return [`Could not connect with "${compute.command.join(" ")}" (exit code ${code}): ${output.trim().slice(-500) || "no answer"}`];
  const file = memory(project, "environment.json");
  writeFileSync(file, JSON.stringify({ ...readJson(file), experimentMachine: found }, null, 2));
  return [
    ...(found["writable"] ? [] : [`The folder ${compute.dir} cannot be written on the remote machine.`]),
    ...(found["tar"] ? [] : ["The remote machine has no tar, which copying the project needs."]),
  ];
}

const CODE = /\.(py|ipynb|sh|r|jl|[cm]?[jt]s|ya?ml|toml|cfg|ini|lock)$/i;

/** Names the code as it is now by its content, and keeps one copy of each version. */
function codeVersion(project: string): string {
  const files = filesIn(project)
    .map((file) => file.replaceAll("\\", "/"))
    // What only reads results does not change them.
    .filter((file) => CODE.test(file) && !/^(paper|analysis|tests?)\//.test(file) && !/(^|\/)\./.test(file))
    .filter((file) => statSync(join(project, file)).size < 2_000_000)
    .sort();
  const version = sha256(
    files.map((file) => `${file} ${sha256(readFileSync(join(project, file)))}`).join("\n"),
  ).slice(0, 12);
  const copy = memory(project, "code", version);
  if (!existsSync(copy)) {
    for (const file of files) {
      mkdirSync(dirname(join(`${copy}.part`, file)), { recursive: true });
      copyFileSync(join(project, file), join(`${copy}.part`, file));
    }
    mkdirSync(`${copy}.part`, { recursive: true });
    renameSync(`${copy}.part`, copy);
  }
  return version;
}

/** The code as it is now, and the version each successful run was made with. */
export function codeState(project: string): {
  readonly version: string;
  readonly runs: ReadonlyArray<{ readonly id: string; readonly version: string }>;
} {
  const runs = memory(project, "runs");
  return {
    version: codeVersion(project),
    runs: (existsSync(runs) ? readdirSync(runs) : []).sort().flatMap((id) => {
      const version = readJson(join(runs, id, "code.json"))?.version;
      return version && readJson(join(runs, id, "metrics.json")) !== null ? [{ id, version }] : [];
    }),
  };
}

/**
 * Clears what an earlier attempt left and records the code this one runs. `fresh` also drops the
 * checkpoints, for a run whose code made them wrong. Doing it twice for one attempt changes nothing.
 */
export function prepare(project: string, id: string, attempt: number, fresh = false): void {
  const dir = runDir(project, id);
  mkdirSync(dir, { recursive: true });
  const record = join(dir, "code.json");
  if (readJson(record)?.attempt === attempt) return;
  rmSync(join(dir, "metrics.json"), { force: true });
  if (fresh) rmSync(join(dir, "checkpoints"), { recursive: true, force: true });
  writeFileSync(record, JSON.stringify({ attempt, version: codeVersion(project) }));
}

function remote(compute: Extract<Compute, { kind: "ssh" }>, script: string) {
  const [command, ...args] = compute.command;
  return [command!, [...args, script]] as const;
}

/** Starts one attempt detached. Starting an attempt that already started does nothing. */
export async function launch(
  project: string,
  compute: Compute,
  experiment: Experiment,
  attempt: number,
  fresh = false,
  freeBytes = FREE_BYTES,
): Promise<void> {
  const dir = runDir(project, experiment.id);
  mkdirSync(dir, { recursive: true });
  if (compute.kind === "ssh") {
    prepare(project, experiment.id, attempt, fresh);
    const at = `.research/runs/${experiment.id}`;
    const script = `.research/remote/${experiment.id}.sh`;
    mkdirSync(memory(project, "remote"), { recursive: true });
    writeFileSync(
      join(project, script),
      [
        `export RESEARCH_RUN_DIR="$PWD/${at}" PYTHONUTF8=1 PYTHONUNBUFFERED=1`,
        `timeout ${Math.ceil(experiment.maxHours * 3600)} sh -c ${posix(experiment.command)} >> ${at}/log.txt 2>&1 & job=$!`,
        `( while :; do date +%s > ${at}/beat && mv ${at}/beat ${at}/heartbeat; [ "$(cat ${at}/stop 2>/dev/null)" = ${attempt} ] && kill $job; sleep 5; done ) & beat=$!`,
        // One that only seemed lost must not speak for the attempt that took its place.
        `wait $job; code=$?; kill $beat; [ "$(cat ${at}/attempt)" = ${attempt} ] && echo $code > ${at}/exit; true`,
        "",
      ].join("\n"),
    );
    const root = remoteRoot(project, compute);
    await pipe(
      [
        "tar",
        [
          "-czf",
          "-",
          ...["./.git", "./.venv", "./node_modules", "./.research/runs", "./.research/archive", "./.research/code", "__pycache__"].map(
            (path) => `--exclude=${path}`,
          ),
          ".",
        ],
      ],
      remote(compute, `mkdir -p ${root} && tar -xzf - -C ${root}`),
      project,
    );
    const [command, args] = remote(
      compute,
      `cd ${root} && mkdir -p ${at} && if [ "$(cat ${at}/attempt 2>/dev/null)" != ${attempt} ]; then cat ${at}/attempt > ${at}/stop 2>/dev/null; rm -${fresh ? "r" : ""}f ${at}/exit ${at}/metrics.json${fresh ? ` ${at}/checkpoints` : ""}; date +%s > ${at}/heartbeat; echo ${attempt} > ${at}/attempt; nohup sh ${script} > /dev/null 2>&1 < /dev/null & fi`,
    );
    const started = await exec(command, args);
    if (started.code !== 0) throw new Error(started.output.slice(-2_000));
    return;
  }
  const last = readJson(join(dir, "status.json"));
  if (last?.attempt === attempt) return;
  const disk = statfsSync(project);
  if (disk.bavail * disk.bsize < freeBytes)
    throw new Error("The disk of the research folder is almost full. Free some space, then resume.");
  // One that only seemed lost, such as after the computer slept, must not run beside the next.
  if (last?.status === "running") {
    writeFileSync(join(dir, "stop"), String(last.attempt));
    await sleep(STOP_MS);
  }
  prepare(project, experiment.id, attempt, fresh);
  const spec = join(dir, "spec.json");
  writeFileSync(
    spec,
    JSON.stringify({ ...experiment, attempt, cwd: project, runDir: dir }, null, 2),
  );
  writeFileSync(
    join(dir, "status.json"),
    JSON.stringify({ attempt, status: "running", heartbeat: Date.now() }),
  );
  spawn(process.execPath, [join(here, "runner.mjs"), spec], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  }).unref();
}

/** Stops the experiments that still run, when nobody waits for them any more. */
export async function stopAll(project: string, compute: Compute): Promise<void> {
  if (compute.kind === "ssh") {
    const [command, args] = remote(
      compute,
      `cd ${remoteRoot(project, compute)} && for run in .research/runs/*/; do [ -f "$run/exit" ] || cp "$run/attempt" "$run/stop"; done`,
    );
    await exec(command, args);
    return;
  }
  const runs = memory(project, "runs");
  if (!existsSync(runs)) return;
  for (const id of readdirSync(runs)) {
    const status = readJson(join(runs, id, "status.json"));
    if (status?.status === "running") writeFileSync(join(runs, id, "stop"), String(status.attempt));
  }
}

/** What an ended experiment amounts to: it counts only with a readable metrics file. */
export function outcome(project: string, id: string, exitCode: number, timedOut = false): RunState {
  const dir = runDir(project, id);
  const log = tail(join(dir, "log.txt"));
  // What a run wrote before it failed is no result, so no number of the paper may come from it.
  if ((timedOut || exitCode !== 0) && existsSync(join(dir, "metrics.json")))
    renameSync(join(dir, "metrics.json"), join(dir, "metrics.failed.json"));
  if (timedOut) return { status: "failed", detail: `Stopped at its time limit.\n${log}` };
  if (exitCode !== 0) return { status: "failed", detail: `Exit code ${exitCode}.\n${log}` };
  if (readJson(join(dir, "metrics.json")) === null)
    return { status: "failed", detail: `No readable metrics.json was written.\n${log}` };
  return { status: "succeeded", detail: "", metrics: sha256(readFileSync(join(dir, "metrics.json"))) };
}

/** How a run stands. `unreachable` counts the looks before this one that the remote machine did not answer. */
export async function poll(
  project: string,
  compute: Compute,
  id: string,
  unreachable = 0,
): Promise<RunState> {
  const dir = runDir(project, id);
  if (compute.kind === "ssh") {
    const at = `.research/runs/${id}`;
    const root = remoteRoot(project, compute);
    const [command, args] = remote(
      compute,
      `cd ${root} && if [ -f ${at}/exit ]; then echo "@@ended $(cat ${at}/exit)"; else echo "@@running $(( $(date +%s) - $(cat ${at}/heartbeat) ))"; tail -c ${LOG_TAIL} ${at}/log.txt 2>/dev/null; fi; true`,
    );
    // The run goes on there while the network or this computer is away.
    const away = (why: string): RunState => {
      if (unreachable >= UNREACHABLE) throw new Error(`The remote machine does not answer. ${why}`);
      return { status: "running", detail: "The remote machine does not answer." };
    };
    const { code, output } = await exec(command, args);
    if (code !== 0) return away(output.slice(-2_000));
    const answer = /@@(ended|running) (-?\d+)\r?\n?([\s\S]*)/.exec(output);
    if (answer === null) throw new Error(`Unexpected answer from the remote machine: ${output.slice(-500)}`);
    const [, state, number, log] = answer;
    if (state === "running") {
      // The whole log comes with the results; until then its end shows how the run is doing.
      writeFileSync(join(dir, "log.txt"), log!);
      return Number(number) * 1000 > LOST_MS
        ? { status: "lost", detail: "The remote process stopped without a result." }
        : { status: "running", detail: "" };
    }
    try {
      await pipe(
        remote(compute, `cd ${root} && tar -czf - --exclude=checkpoints ${at}`),
        ["tar", ["-xzf", "-"]],
        project,
      );
    } catch (error) {
      return away(String(error));
    }
    return outcome(project, id, Number(number), Number(number) === 124);
  }
  let status = readJson(join(dir, "status.json"));
  const silent = () => status !== null && status.status !== "ended" && Date.now() - status.heartbeat > LOST_MS;
  if (silent()) {
    await sleep(WAKE_MS);
    status = readJson(join(dir, "status.json")) ?? status;
  }
  if (status?.status === "ended") return outcome(project, id, status.exitCode, status.timedOut);
  return silent()
    ? { status: "lost", detail: "The process stopped without a result." }
    : { status: "running", detail: "" };
}

// ---------------------------------------------------------------- the search for a better method

export type Search = {
  readonly metric: string;
  readonly higherIsBetter: boolean;
  readonly baseline: string;
};

/**
 * Ranks the ideas tried so far by the score in their own metrics file and writes .research/ideas.md.
 * An idea wins only with a better score than the baseline, so `best` is the baseline until one does.
 */
export function leaderboard(
  project: string,
  { metric, higherIsBetter, baseline }: Search,
  ideas: ReadonlyArray<{ readonly id: string; readonly hypothesis: string }>,
): { readonly best: string; readonly baseline: number | null; readonly table: string } {
  const score = (id: string) => {
    const value = at(readJson(join(runDir(project, id), "metrics.json")), metric);
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  const start = score(baseline);
  const rows = [{ id: baseline, hypothesis: "The baseline", score: start }].concat(
    ideas.map((idea) => ({ ...idea, score: score(idea.id) })),
  );
  const sign = higherIsBetter ? 1 : -1;
  const best = rows.reduce((leader, row) =>
    row.score !== null && (leader.score === null || (row.score - leader.score) * sign > 0) ? row : leader,
  );
  const cell = (text: string) => text.replace(/\s+/g, " ").replaceAll("|", "\\|");
  const table = [
    `| Experiment | ${cell(metric)} (${higherIsBetter ? "higher" : "lower"} is better) | Idea |`,
    "| --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| ${row.id}${row === best ? " (best)" : ""} | ${row.score ?? "no score"} | ${cell(row.hypothesis)} |`,
    ),
  ].join("\n");
  writeFileSync(
    memory(project, "ideas.md"),
    `# Search for a better method\n\nThe coordinator ranks the ideas by their validation score and picks the best.\n\n${table}\n`,
  );
  return { best: best.id, baseline: start, table };
}

/** Splits proposed analyses into those whose files exist and those that would need new runs. */
/** An agent on Windows may write a path its way. */
const slashes = (path: string) => path.replaceAll("\\", "/");

export function feasible<A extends { readonly files: ReadonlyArray<string> }>(
  project: string,
  analyses: ReadonlyArray<A>,
  most: number,
): { readonly accepted: ReadonlyArray<A>; readonly rejected: ReadonlyArray<A> } {
  const possible = analyses.filter(
    ({ files }) =>
      files.length > 0 && files.every((file) => RESULT.test(slashes(file)) && existsSync(join(project, slashes(file)))),
  );
  const accepted = possible.slice(0, most);
  return { accepted, rejected: analyses.filter((analysis) => !accepted.includes(analysis)) };
}

// ---------------------------------------------------------------- evidence

/** Without xspace, TeX drops the space after a macro and prints "30seeds". */
const MACRO_SETUP = "\\usepackage{xspace}\n\\xspaceaddexceptions{]\\%\\textendash}\n";

const at = (value: unknown, path: string) =>
  path
    .split(".")
    .reduce<unknown>((inner, key) => (inner as Record<string, unknown> | null)?.[key], value);

/** A file that an experiment or the analysis wrote. */
const RESULT = /^(\.\/)?\.research\/(analysis|runs)\/(?!.*\.\.)/;

/** The files that hold measured numbers. */
const SOURCE = /^(\.\/)?\.research\/(analysis\/results\.json|runs\/[A-Za-z0-9_-]+\/metrics\.json)$/;

/**
 * Checks every claimed number against the result file it cites and writes the ones that hold as
 * LaTeX macros, so the paper prints measured values only.
 */
export function checkClaims(
  project: string,
  /** The SHA-256 of each run's metrics when it ended, by run id. */
  metrics: Readonly<Record<string, string>> = {},
): ReadonlyArray<string> {
  const edited = Object.entries(metrics).flatMap(([id, digest]) => {
    const file = join(runDir(project, id), "metrics.json");
    return existsSync(file) && sha256(readFileSync(file)) === digest
      ? []
      : [`.research/runs/${id}/metrics.json is not what the run wrote. Restore it, or say in your summary why you cannot.`];
  });
  if (edited.length > 0) return edited;
  const claims = readJson(memory(project, "analysis", "claims.json"));
  if (!Array.isArray(claims)) return ["analysis/claims.json is missing or is not a JSON array."];
  if (claims.length === 0) return ["analysis/claims.json lists no claims."];
  const problems: string[] = [];
  const macros: string[] = [];
  const seen = new Set<string>();
  for (const claim of claims) {
    const label = `Claim ${claim?.macro ?? JSON.stringify(claim)}`;
    if (!/^[A-Za-z]+$/.test(claim?.macro ?? "")) problems.push(`${label}: macro must be letters only.`);
    else if (seen.has(claim.macro)) problems.push(`${label}: macro is used twice.`);
    else {
      seen.add(claim.macro);
      const measured = at(readJson(join(project, String(claim.source))), String(claim.path));
      const digits = Number.isInteger(claim.digits) ? claim.digits : 2;
      if (!SOURCE.test(String(claim.source).replaceAll("\\", "/")))
        problems.push(
          `${label}: source must be .research/analysis/results.json or a run's metrics.json, not ${claim.source}.`,
        );
      else if (typeof claim.value !== "number" || typeof (claim.scale ?? 1) !== "number")
        problems.push(`${label}: value and scale must be numbers.`);
      else if (typeof measured !== "number")
        problems.push(`${label}: ${claim.source} has no number at ${claim.path}.`);
      else if (Math.abs(measured * (claim.scale ?? 1) - claim.value) > 0.5 * 10 ** -digits + 1e-9)
        problems.push(`${label}: claims ${claim.value}, ${claim.source} holds ${measured}.`);
      else
        macros.push(
          `\\newcommand{\\res${claim.macro}}{\\ensuremath{${(measured * (claim.scale ?? 1)).toFixed(digits)}}\\xspace}`,
        );
    }
  }
  if (problems.length === 0) {
    mkdirSync(join(project, "paper"), { recursive: true });
    writeFileSync(join(project, "paper", "numbers.tex"), `${MACRO_SETUP}${macros.join("\n")}\n`);
  }
  return problems;
}

/**
 * Checks that .research/analysis/figures.json names, for every figure, the script that draws it and
 * the result files it reads, so that no figure shows data nobody measured.
 */
export function checkFigures(project: string): ReadonlyArray<string> {
  const folder = join(project, "paper", "figures");
  const figures = existsSync(folder)
    ? filesIn(folder)
        .filter((file) => /\.(pdf|png|jpe?g)$/i.test(file))
        .map((file) => `paper/figures/${file.replaceAll("\\", "/")}`)
    : [];
  if (figures.length === 0) return [];
  const listed = readJson(memory(project, "analysis", "figures.json"));
  if (!Array.isArray(listed)) return ["analysis/figures.json is missing or is not a JSON array."];
  return figures.flatMap((figure) => {
    const entry = listed.find(({ file } = {} as any) => slashes(String(file)).replace(/^\.\//, "") === figure);
    if (!entry) return [`${figure} is not listed in analysis/figures.json.`];
    if (!entry.script || !existsSync(join(project, slashes(String(entry.script)))))
      return [`${figure}: its script ${entry.script ?? ""} does not exist.`];
    // A drawing of the method shows no data.
    if (entry.diagram === true) return [];
    const sources: ReadonlyArray<unknown> = Array.isArray(entry.sources) ? entry.sources : [];
    if (sources.length === 0) return [`${figure}: it names no result files as its sources.`];
    return sources
      .map((source) => slashes(String(source)))
      .filter((source) => !RESULT.test(source) || !existsSync(join(project, source)))
      .map((source) => `${figure}: its source ${source} is not a file in .research/runs or .research/analysis.`);
  });
}

const paperSource = (project: string) => {
  const paper = join(project, "paper");
  return (existsSync(paper) ? filesIn(paper) : [])
    .filter((file) => file.endsWith(".tex"))
    .map((file) => ({ file, text: readFileSync(join(paper, file), "utf8").replace(/(?<!\\)%.*$/gm, "") }));
};
const citedKeys = (source: string) =>
  new Set(
    [...source.matchAll(/\\(?!(?:set)?citestyle)[a-zA-Z]*cite[a-zA-Z]*\*?(?:\[[^\]]*\])*\{([^}]+)\}/g)].flatMap((match) =>
      match[1]!.split(",").map((key) => key.trim()).filter((key) => key !== "*"),
    ),
  );

/** main.tex with its inputs in place, without the preamble. */
function wholeText(project: string): string {
  const files = new Map(paperSource(project).map(({ file, text }) => [file.replaceAll("\\", "/"), text]));
  const inlined = (file: string, seen: ReadonlyArray<string>): string =>
    (files.get(file) ?? "").replace(/\\(?:input|include)\{([^}]+)\}/g, (_, name: string) => {
      const path = name.trim().replace(/^(?:\.\/)+/, "");
      const inner = path.endsWith(".tex") ? path : `${path}.tex`;
      return inner === "numbers.tex" || seen.includes(inner) ? "" : inlined(inner, [...seen, inner]);
    });
  return inlined("main.tex", ["main.tex"]).replace(/^[\s\S]*?\\begin\{document\}/, "");
}
/** The text a reader meets first, without the appendix. */
const mainText = (project: string): string =>
  wholeText(project).replace(
    /\\(?:appendix\b|bibliography\{|printbibliography|begin\{thebibliography\}|end\{document\})[\s\S]*$/,
    "",
  );

/** Names only the code has, and text set as code. */
const CODE_LIKE = [
  /\\(?:texttt|mathtt|path|lstinline|code)\*?\s*\{(?:[^{}]|\{[^{}]*\})*\}|\\verb\*?([^a-zA-Z\s*])[^\n]*?\1|\\(?:ttfamily|tt)\b|\\begin\{(?:verbatim|lstlisting|minted)\*?\}/g,
  /(?<![\w/.-])[\w./-]*\w(?:\\_\w+)*\.(?:csv|tsv|jsonl?|py|ipynb|zip|xlsx?|parquet|npz|npy|pkl|pth?|sh|ya?ml|toml|lock)\b/g,
  /(?<![\w\\])[a-zA-Z]\w*(?:\\_\w+)+/g,
  // A package with its build, such as torch==2.1 or 2.1.0+cu130.
  /\b[\w-]+==[\w.+]+|\b\d+\.\d+(?:\.\d+)?\+\w+/g,
  // The address of a model or dataset in a repository, such as indolem/indobert-base-uncased.
  /(?<![\w/.-])[a-z][\w-]*\/(?:[\w.-]*-(?:base|small|large|tiny|mini|uncased|cased|v?\d[\w.]*|p\d)\b[\w.-]*|[A-Z][A-Z0-9_-]{3,})(?![\w/])/g,
  /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{12,}\b/g,
];
function codeNames(text: string): ReadonlyArray<string> {
  const said = text
    .replace(/\\(?:includegraphics|label|url|href|input|include|graphicspath|(?:page|auto|name|c|C|eq)?ref|[a-zA-Z]*cite[a-zA-Z]*|hypertarget|hyperref)\*?(?:\[[^\]]*\])*\{[^}]*\}/g, " ")
    .replace(/\$[^$]*\$/g, (math) => (/\\(?:texttt|mathtt)/.test(math) ? math : " "));
  let rest = said;
  const names: Array<string> = [];
  for (const pattern of CODE_LIKE)
    rest = rest.replace(pattern, (match) => {
      names.push(match.replace(/^\\(?:texttt|mathtt|path|lstinline|code)\*?\s*\{([\s\S]*)\}$/, "$1").replace(/\\allowbreak\s*|\\(?=[_#%&$])/g, "").replace(/\s+/g, " "));
      return " ";
    });
  return [...new Set(names)];
}
/**
 * File names, variables, settings, and anything in a code font. The main text has none. The appendix
 * may have them in one table for those who repeat the study.
 */
export function codeInPaper(project: string): ReadonlyArray<string> {
  const appendix = /\\appendix\b([\s\S]*)$/.exec(wholeText(project))?.[1] ?? "";
  const tables = appendix.match(/\\begin\{(table\*?|longtable|sidewaystable)\}[\s\S]*?\\end\{\1\}/g) ?? [];
  const outside = tables.reduce((text, table) => text.replace(table, () => " "), appendix);
  const listed = (names: ReadonlyArray<string>) => names.slice(0, 40).join(", ") + (names.length > 40 ? ", and " + (names.length - 40) + " more" : "");
  const [main, loose] = [codeNames(mainText(project)), codeNames(outside)];
  const withCode = tables.filter((table) => codeNames(table).length > 0).length;
  return [
    ...(main.length > 0 ? ["main text: say what these mean instead of their name in the code: " + listed(main)] : []),
    ...(loose.length > 0 ? ["appendix, outside its table for reproduction: " + listed(loose)] : []),
    ...(withCode > 1 ? ["appendix: " + withCode + " tables hold names from the code. Only the one for reproduction may"] : []),
  ];
}

/**
 * The argument of the paper without its prose: each heading, and the first sentence of each
 * paragraph below it. Read in order, it shows whether the paper argues or only lists.
 */
export function paperOutline(project: string): ReadonlyArray<string> {
  const text = mainText(project)
    .replace(/\\begin\{(figure|table|equation|align|tabular|algorithm|tikzpicture)(\*?)\}[\s\S]*?\\end\{\1\2\}/g, "")
    .replace(/\\(?:begin|end)\{abstract\}/g, (match) => (match.includes("begin") ? "\n\n\\section{Abstract}\n\n" : "\n\n"))
    .replace(/\\((?:sub)*section|paragraph)\*?(?:\[[^\]]*\])?(\{(?:[^{}]|\{[^{}]*\})*\})/g, "\n\n\\$1$2\n\n");
  return text.split(/\n\s*\n/).flatMap((raw) => {
    const block = raw.replace(/\s+/g, " ").trim();
    const heading = /^\\((?:sub)*section|paragraph)\{(.*)\}$/.exec(block);
    if (heading) return [`${heading[1] === "section" ? "\n# " : "## "}${heading[2]}`];
    if (!/[a-z\u0080-\uffff]{3}.*\s/i.test(block.replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])*(?:\{[^}]*\})*/g, ""))) return [];
    return [`- ${/^.*?[.!?。！？](?=\s+[A-Z\\\u0080-\uffff]|$)/.exec(block)?.[0] ?? block}`];
  });
}

/** What makes a paper read like the log of a study, in the text before the appendix. */
function lintStory(project: string): ReadonlyArray<string> {
  const text = mainText(project);
  const found = (pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map((match) => match[0].replace(/\s+/g, " ")))].slice(0, 8);
  const abstract = /\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}/.exec(text)?.[1] ?? "";
  const length = abstract.split(/\s+/).filter(Boolean).length;
  const numbers = abstract.match(/\\res[A-Z][a-zA-Z]*|(?<![\w.])\d[\d.,]*/g)?.length ?? 0;
  const labels = found(/\b(?:Conditions?|Variants?|Configurations?|Arms?)[~\s]+\(?[A-Z]\d?\b|\b(?:H|RQ)\d\b/g);
  const filler = found(/\b(?:it is (?:worth noting|important to note)|in the realm of|needless to say|delves? into|plays? a (?:crucial|pivotal|vital) role|sheds? light on)\b/gi);
  const dashes = text.match(/(?<!-)---(?!-)|\u2014/g)?.length ?? 0;
  return [
    ...(length > 200 ? [`abstract: ${length} words, at most 200`] : []),
    ...(numbers > 4 ? [`abstract: ${numbers} numbers; name only those that carry the answer`] : []),
    ...(labels.length > 0 ? [`main text: labels of the plan or the code instead of what they mean: ${labels.join(", ")}`] : []),
    ...(filler.length > 0 ? [`main text: words that say nothing: ${filler.join(", ")}`] : []),
    ...(dashes > 3 ? [`main text: ${dashes} em dashes, at most 3`] : []),
  ];
}

/**
 * What a program can see in the paper's source that a reader may object to. These are hints for the
 * reviewer, not errors: a learning rate typed by hand is fine, a result typed by hand is not.
 */
export function lintPaper(project: string): ReadonlyArray<string> {
  const files = paperSource(project).filter(({ file }) => file !== "numbers.tex");
  const all = files.map(({ text }) => text).join("\n");
  const lines = files.flatMap(({ file, text }) =>
    text.split("\n").map((line, index) => ({ where: `${file}:${index + 1}`, line })),
  );
  // Layout lengths and the arguments of these commands are not statements.
  const said = (line: string) =>
    line
      .replace(/\\(?:includegraphics|vspace|hspace|setlength|usepackage|documentclass|label|url|href|input|(?:page|auto|c|C|eq)?ref|[a-zA-Z]*cite[a-zA-Z]*)\*?(?:\[[^\]]*\])*(?:\{[^}]*\})+/g, " ")
      .replace(/\d*\.?\d+\s*(?:\\(?:text|line|column)width|pt|em|ex|cm|mm|in)\b/g, " ");
  const typed = lines.flatMap(({ where, line }) => {
    const numbers = said(line).match(/(?<![\w.])\d+(?:\.\d+)?\s*\\%|(?<![\w.])\d+\.\d+(?![\w.])/g);
    return numbers ? [`${where}: typed by hand, a result must use its \\res macro: ${numbers.join(", ")}`] : [];
  });
  const surprise = lines
    .filter(({ line }) => /surprising|unexpected/i.test(line) && !/\\[a-zA-Z]*cite/.test(line))
    .map(({ where }) => `${where}: calls a finding surprising without a source for what was expected`);
  const rules = lines
    .filter(({ line }) => /\\hline|\\begin\{tabular[x*]?\}[^\n]*\|/.test(line))
    .map(({ where }) => `${where}: a table with boxed lines; booktabs rules read better`);
  const labels = [...all.matchAll(/\\label\{((?:fig|tab)[^}]*)\}/g)].map((match) => match[1]!);
  const mentioned = new Set(
    [...all.matchAll(/\\[a-zA-Z]*ref\*?\{([^}]+)\}/g)].flatMap((match) => match[1]!.split(",").map((key) => key.trim())),
  );
  const figures = join(project, "paper", "figures");
  const bib = join(project, "paper", "refs.bib");
  const cited = citedKeys(all);
  return [
    ...typed.slice(0, 40),
    ...lintStory(project),
    ...codeInPaper(project),
    ...surprise,
    ...rules,
    ...labels.filter((label) => !mentioned.has(label)).map((label) => `${label}: never mentioned in the text`),
    ...(existsSync(figures) ? filesIn(figures) : [])
      .filter((file) => file.endsWith(".pdf") && !all.includes(file.replaceAll("\\", "/").replace(/\.pdf$/, "")))
      .map((file) => `figures/${file}: made but not in the paper`),
    ...(existsSync(bib) ? bibEntries(readFileSync(bib, "utf8")) : [])
      .filter(({ key }) => !cited.has(key))
      .map(({ key }) => `${key}: in refs.bib but never cited`),
  ];
}

/** Keeps a copy of the paper's sources, named by their content, so that a revision can be compared. */
export function keepDraft(project: string): string {
  const paper = join(project, "paper");
  const files = paperSource(project).map(({ file }) => file).concat(existsSync(join(paper, "refs.bib")) ? "refs.bib" : []);
  const version = sha256(
    files.map((file) => `${file} ${sha256(readFileSync(join(paper, file)))}`).join("\n"),
  ).slice(0, 12);
  const copy = memory(project, "drafts", version);
  for (const file of files) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    copyFileSync(join(paper, file), join(copy, file));
  }
  return version;
}

const words = (title: string) =>
  new Set(
    title
      .replace(/<[^>]+>|\\[a-zA-Z]+/g, " ")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .match(/[\p{L}\p{N}]{2,}/gu) ?? [],
  );
export function sameTitle(left: string, right: string): boolean {
  const [a, b] = [words(left), words(right)];
  const shared = [...a].filter((word) => b.has(word)).length;
  return shared > 0 && shared / Math.min(a.size, b.size) >= 0.8;
}

export function bibEntries(bib: string) {
  return bib
    .split(/^\s*@/m)
    .slice(1)
    .flatMap((raw) => {
      const key = /^\w+\s*\{\s*([^,\s]+)/.exec(raw)?.[1];
      const field = (name: string) => {
        const start = new RegExp(`(?:^|[\\s,])${name}\\s*=\\s*`, "i").exec(raw);
        if (!start) return undefined;
        const rest = raw.slice(start.index + start[0].length);
        if (rest[0] === '"') return rest.slice(1, rest.indexOf('"', 1));
        if (rest[0] !== "{") return /^[^,\s}]+/.exec(rest)?.[0];
        let depth = 0;
        for (let index = 0; index < rest.length; index++) {
          if (rest[index] === "{") depth++;
          if (rest[index] === "}" && --depth === 0)
            return rest.slice(1, index).replace(/[{}]/g, "");
        }
        return undefined;
      };
      return key
        ? [{ key, title: field("title") ?? "", doi: field("doi"), eprint: field("eprint"), url: field("url") }]
        : [];
    });
}

/** The DOI of the work with exactly this title. A search always finds something, so near is not enough. */
async function findDoi(title: string): Promise<string | null> {
  const wanted = words(title);
  if (wanted.size < 4) return null;
  const query = new URLSearchParams({ "query.bibliographic": title, rows: "3", select: "title,DOI" });
  const response = await fetch(`https://api.crossref.org/works?${query}`, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { message } = (await response.json()) as {
    message?: { items?: ReadonlyArray<{ DOI: string; title?: ReadonlyArray<string> }> };
  };
  const found = message?.items?.find((item) => {
    const got = words(item.title?.[0] ?? "");
    return got.size === wanted.size && [...wanted].every((word) => got.has(word));
  });
  return found?.DOI ?? null;
}

type Published = { readonly title: string; readonly retracted?: string | undefined };
type BibEntry = ReturnType<typeof bibEntries>[number];

const arxivId = (entry: BibEntry) =>
  /(\d{4}\.\d{4,5})/.exec(entry.eprint ?? "")?.[1] ??
  /arxiv[./](?:abs\/|pdf\/)?(\d{4}\.\d{4,5})/i.exec(`${entry.doi ?? ""} ${entry.url ?? ""}`)?.[1];

/** What a registry said about an id. A paper is checked after each change, and its references rarely change. */
const ANSWER_MS = 6 * 3_600_000;
const answers = new Map<string, { readonly at: number; readonly work: Published }>();
const answered = (id: string) => {
  const known = answers.get(id);
  return known !== undefined && Date.now() - known.at < ANSWER_MS ? known.work : undefined;
};
const keep = (id: string, work: Published) => {
  answers.set(id, { at: Date.now(), work });
  return work;
};

/** Asks arXiv for all at once, as it wants few requests. One it leaves out is asked for alone later. */
async function askArxiv(ids: ReadonlyArray<string>): Promise<void> {
  const response = await fetch(`https://export.arxiv.org/api/query?max_results=${ids.length}&id_list=${ids.join(",")}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) return;
  for (const [, entry = ""] of (await response.text()).matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const id = /<id>[^<]*\/abs\/(\d{4}\.\d{4,5})/.exec(entry)?.[1];
    const title = /<title>([\s\S]*?)<\/title>/.exec(entry)?.[1];
    if (id && title) keep(`arxiv:${id}`, { title });
  }
}

async function published(entry: BibEntry): Promise<Published | null> {
  const arxiv = arxivId(entry);
  const doi = entry.doi?.replace(/^https?:\/\/(dx\.)?doi\.org\//, "");
  if (!arxiv && !doi) return null;
  const id = arxiv ? `arxiv:${arxiv}` : `doi:${doi}`;
  const known = answered(id);
  if (known) return known;
  const response = await fetch(
    arxiv
      ? `https://export.arxiv.org/api/query?id_list=${arxiv}`
      : `https://api.crossref.org/works/${encodeURIComponent(doi!)}`,
    { signal: AbortSignal.timeout(20_000) },
  );
  if (response.status === 404) return { title: "" };
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (arxiv) {
    const title = /<entry>[\s\S]*?<title>([\s\S]*?)<\/title>/.exec(await response.text())?.[1] ?? "";
    return title === "" ? { title } : keep(id, { title });
  }
  const { message } = (await response.json()) as {
    message?: {
      title?: ReadonlyArray<string>;
      "updated-by"?: ReadonlyArray<{ readonly type: string; readonly DOI: string }>;
    };
  };
  return keep(id, {
    title: message?.title?.[0] ?? "",
    retracted: message?.["updated-by"]?.find(({ type }) => ["retraction", "withdrawal", "removal"].includes(type))?.DOI,
  });
}

/** Checks that every cited key exists, that its DOI or arXiv id carries the cited title, and that it still stands. */
export async function checkCitations(
  project: string,
): Promise<{ readonly problems: ReadonlyArray<string>; readonly unchecked: ReadonlyArray<string> }> {
  const paper = join(project, "paper");
  const cited = citedKeys(paperSource(project).map(({ text }) => text).join("\n"));
  const bib = join(paper, "refs.bib");
  const entries = existsSync(bib) ? bibEntries(readFileSync(bib, "utf8")) : [];
  const problems = [...cited]
    .filter((key) => !entries.some((entry) => entry.key === key))
    .map((key) => `${key}: cited but absent from refs.bib.`);
  if (cited.size === 0) problems.push("The paper cites nothing.");
  const unchecked: string[] = [];
  const wanted = entries.filter((candidate) => cited.has(candidate.key));
  const ids = [...new Set(wanted.flatMap((entry) => arxivId(entry) ?? []))].filter((id) => !answered(`arxiv:${id}`));
  // Each is asked for alone when this fails.
  if (ids.length > 1) await askArxiv(ids).catch(() => {});
  for (const entry of wanted) {
    try {
      const work = await published(entry);
      if (work === null) {
        const doi = await findDoi(entry.title);
        if (doi) problems.push(`${entry.key}: has no DOI. Add doi = {${doi}} if that is this work.`);
        else unchecked.push(`${entry.key}: has neither a DOI nor an arXiv id.`);
      } else if (work.title === "") problems.push(`${entry.key}: its DOI or arXiv id does not exist.`);
      else if (!sameTitle(work.title, entry.title))
        problems.push(`${entry.key}: its identifier belongs to "${work.title.trim()}".`);
      else if (work.retracted)
        problems.push(`${entry.key}: was retracted (https://doi.org/${work.retracted}). Do not rely on it.`);
    } catch (error) {
      unchecked.push(`${entry.key}: lookup failed (${error instanceof Error ? error.message : error}).`);
    }
  }
  return { problems, unchecked };
}

export async function compilePaper(
  project: string,
): Promise<{ readonly pdf: string | null; readonly log: string }> {
  const paper = join(project, "paper");
  const own = join(homedir(), "bin", platform() === "win32" ? "tectonic.exe" : "tectonic");
  const { code, output } = await exec(existsSync(own) ? own : "tectonic", ["--keep-logs", "main.tex"], {
    cwd: paper,
    timeoutMs: 600_000,
  });
  if (code !== 0) return { pdf: null, log: output.slice(-LOG_TAIL) };
  // tectonic exits cleanly with undefined references and with letters its font does not have, which
  // the PDF then leaves out; only the TeX log names them.
  const tex = readFileSync(join(paper, "main.log"), "utf8")
    .replace(/\r\n/g, "\n")
    // TeX breaks its lines after 79 letters, also within a word.
    .replace(/(?<=^.{79})\n/gm, "")
    .replace(/\n/g, " ");
  const missing = [
    ...(tex.match(/(?:Citation|Reference) \S+ (?:on page \S+ )?undefined/g) ?? []),
    // TikZ reads its input in the nullfont, where nothing is meant to show.
    ...(tex.match(/Missing character: There is no \S+ (?:\([^)]*\) )?in font (?!nullfont)[^!]{1,60}/g) ?? []),
  ];
  return missing.length === 0
    ? { pdf: join(paper, "main.pdf"), log: "" }
    : { pdf: null, log: [...new Set(missing)].slice(0, 40).join("\n") };
}

/** Renders the pages of a PDF as images. An agent sees a layout only as an image. */
const RENDER = `import pathlib, sys, pymupdf
out = pathlib.Path(sys.argv[1])
for name in sys.argv[2:]:
    pdf = pathlib.Path(name)
    with pymupdf.open(pdf) as document:
        for index, page in enumerate(document):
            page.get_pixmap(dpi=110).save(out / f"{pdf.stem}-{index + 1:02}.png")
`;

/**
 * Writes the paper's pages and its figures as images to .research/preview/, with the lines that
 * run into the margin in layout.txt and hints about the source in lint.txt. Returns why it could
 * not, or "" when it did.
 */
export async function preview(project: string): Promise<string> {
  const out = memory(project, "preview");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const paper = join(project, "paper");
  const figures = join(paper, "figures");
  const pdfs = [
    join(paper, "main.pdf"),
    ...(existsSync(figures) ? filesIn(figures).map((file) => join(figures, file)) : []),
  ].filter((file) => file.endsWith(".pdf") && existsSync(file));
  const log = join(paper, "main.log");
  if (existsSync(log))
    writeFileSync(
      join(out, "layout.txt"),
      readFileSync(log, "utf8").match(/^Overfull \\hbox .*$/gm)?.join("\n") ?? "Every line fits.",
    );
  writeFileSync(join(out, "lint.txt"), lintPaper(project).join("\n") || "Nothing found.");
  writeFileSync(join(out, "outline.txt"), paperOutline(project).join("\n").trim());
  if (pdfs.length === 0) return "There is no PDF yet.";
  const { code, output } = await exec(
    "uv",
    ["run", "--no-project", "--with", "pymupdf", "python", "-c", RENDER, out, ...pdfs],
    { timeoutMs: 300_000 },
  );
  return code === 0 ? "" : output.slice(-1_000);
}
