// What research-app does when the app or a process goes away: node --test scripts/control.test.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

/** The scripts beside an app that answers from `state.json`, in a folder with letters a .cmd garbles. */
function place() {
  const root = join(mkdtempSync(join(tmpdir(), "control-")), "José 研究");
  const project = join(root, "study");
  cpSync(import.meta.dirname, join(root, "scripts"), { recursive: true });
  mkdirSync(join(root, "app/dist"), { recursive: true });
  mkdirSync(join(root, "tools"));
  mkdirSync(join(project, ".research"), { recursive: true });
  const file = join(root, "state.json");
  writeFileSync(
    join(root, "app/dist/bin.mjs"),
    `import { appendFileSync, readFileSync } from "node:fs";
const [kind, action, id] = process.argv.slice(2);
appendFileSync(${JSON.stringify(join(root, "calls.txt"))}, process.argv.slice(2).join(" ") + "\\n");
const state = JSON.parse(readFileSync(${JSON.stringify(file)}, "utf8"));
if (state.closed) { console.error("The app is not running."); process.exit(1); }
const answer = { "workflow show": { run: { runId: id, endedAt: "x" }, steps: [{ name: "intake", result: { project: ${JSON.stringify(project)} } }, { name: "paper", threadId: "t" }] },
  "workflow list": [], "workflow start": { run: { runId: "r", status: "running", startedAt: state.startedAt, endedAt: null } }, "project add": {},
  "thread show": { thread: { status: state.status, latestRunId: "2", pendingRequestCount: 0 }, messages: [{ role: "assistant", text: "All done." }], error: null } };
console.log(JSON.stringify(answer[kind + " " + action]));
`,
  );
  const tasks = join(project, ".research/tasks.json");
  const set = (state: object) => writeFileSync(file, JSON.stringify(state));
  const run = (...args: ReadonlyArray<string>) =>
    spawnSync(process.execPath, [join(root, "scripts/control.mjs"), join(root, "data"), ...args], { encoding: "utf8" });
  const read = () => JSON.parse(readFileSync(tasks, "utf8"));
  return { root, project, tasks, set, run, read };
}
const task = { id: "task-1", stage: "paper", title: "Edit", by: "agent", startedAt: "2026-01-01T00:00:00Z", endedAt: null, failed: false };
/** The id of a process that has ended. */
const gone = () => spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }).stdout.trim();

test("work whose process was killed is followed again, and ends with its agent's answer", async () => {
  const { tasks, set, run, read } = place();
  set({ status: "completed" });
  writeFileSync(tasks, JSON.stringify([{ ...task, threadId: "t", pid: Number(gone()) }, { ...task, id: "task-2", threadId: null, pid: Number(gone()) }]));
  assert.equal(run("tasks", "r").status, 0);
  for (let waited = 0; waited < 40 && read()[0].endedAt === null; waited++) await sleep(250);
  assert.partialDeepStrictEqual(read(), [{ failed: false, answer: "All done." }, { failed: true }]);
  assert.match(run("tasks", "r").stdout, /task-1  done[\s\S]*task-2  failed/);
});

test("a study that is there already is named as such, and a closed app is an error", () => {
  const { project, set, run } = place();
  set({ startedAt: "2026-01-01T00:00:00Z" });
  assert.match(run("start", project).stdout, /nothing of this request was used/);
  set({ startedAt: "2999-01-01T00:00:00Z" });
  assert.doesNotMatch(run("start", project).stdout, /nothing of this request/);
  set({ closed: true });
  const closed = run("list");
  assert.equal(closed.status, 1);
  assert.match(closed.stderr, /not running/);
});

test("the data folder keeps its letters on the way through the launcher", () => {
  const { root, set, run } = place();
  set({});
  const data = join(root, "data");
  writeFileSync(join(root, "tools/research-app.data"), data);
  const done = spawnSync(process.execPath, [join(root, "scripts/control.mjs"), "-", "list"], { encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr);
  assert.ok(readFileSync(join(root, "calls.txt"), "utf8").includes(`--base-dir ${data}`));
  assert.equal(run("list").status, 0);
});
