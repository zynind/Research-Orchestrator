// Runs one experiment detached from T3 Code: node runner.mjs <spec.json>
import { spawn, spawnSync } from "node:child_process";
import { openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const spec = JSON.parse(readFileSync(process.argv[2], "utf8"));
const statusFile = join(spec.runDir, "status.json");
const startedAt = new Date().toISOString();

const report = (fields) => {
  const next = `${statusFile}.next`;
  const status = { attempt: spec.attempt, startedAt, heartbeat: Date.now(), ...fields };
  writeFileSync(next, JSON.stringify(status));
  try {
    renameSync(next, statusFile);
  } catch {
    // Windows refuses the rename while a poll has the file open; the next heartbeat repeats it.
    if (fields.status !== "running") writeFileSync(statusFile, JSON.stringify(status));
  }
};

const env = { ...process.env, RESEARCH_RUN_DIR: spec.runDir, PYTHONUTF8: "1", PYTHONUNBUFFERED: "1" };
delete env.ELECTRON_RUN_AS_NODE;

const log = openSync(join(spec.runDir, "log.txt"), "a");
const child = spawn(spec.command, {
  cwd: spec.cwd,
  env,
  shell: true,
  windowsHide: true,
  detached: process.platform !== "win32",
  stdio: ["ignore", log, log],
});
report({ status: "running" });
const beat = setInterval(() => report({ status: "running" }), 15_000);

const kill = () => {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  } else process.kill(-child.pid, "SIGKILL");
};
let timedOut = false;
const limit = setTimeout(() => {
  timedOut = true;
  kill();
}, spec.maxHours * 3_600_000);

// The coordinator asks for the end of one attempt by writing its number.
const asked = setInterval(() => {
  try {
    if (Number(readFileSync(join(spec.runDir, "stop"), "utf8")) === spec.attempt) kill();
  } catch {
    // Nobody asked.
  }
}, 1_500);

const end = (exitCode) => {
  clearInterval(beat);
  clearInterval(asked);
  clearTimeout(limit);
  report({ status: "ended", exitCode, timedOut });
};
child.on("error", () => end(-1));
child.on("exit", (code) => end(code ?? -1));
