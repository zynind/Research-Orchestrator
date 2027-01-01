// Runs one experiment detached from T3 Code: node runner.mjs <spec.json>
import { spawn, spawnSync } from "node:child_process";
import { openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const spec = JSON.parse(readFileSync(process.argv[2], "utf8"));
const statusFile = join(spec.runDir, "status.json");
const startedAt = new Date().toISOString();

const report = (fields) => {
  // One that only seemed lost must not speak for the attempt that took its place.
  try {
    if (JSON.parse(readFileSync(statusFile, "utf8")).attempt > spec.attempt) return;
  } catch {
    // Nothing is there yet.
  }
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
// The app keeps the computer awake for its agents, but not for an experiment. This ends with the runner.
const awake = setTimeout(() => {
  const own = String(process.pid);
  const [command, args] =
    process.platform === "win32"
      ? [
          join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
          [
            "-NoProfile", "-NonInteractive", "-Command",
            `$t = Add-Type -Name Power -Namespace Research -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'; [void]$t::SetThreadExecutionState([uint32]2147483649); Wait-Process -Id ${own}`,
          ],
        ]
      : process.platform === "darwin"
        ? ["caffeinate", ["-i", "-w", own]]
        : ["systemd-inhibit", ["--what=sleep", "--who=Research Orchestrator", "--why=An experiment is running", "--mode=block", "sh", "-c", `while kill -0 ${own} 2>/dev/null; do sleep 5; done`]];
  // A computer without the program sleeps as it is set to.
  spawn(command, args, { stdio: "ignore", windowsHide: true }).on("error", () => {}).unref();
}, 30_000);
const limit = setTimeout(() => {
  timedOut = true;
  kill();
  // A timer holds at most 24 days, and one for longer would end at once.
}, Math.min(spec.maxHours * 3_600_000, 2 ** 31 - 1));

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
  clearTimeout(awake);
  report({ status: "ended", exitCode, timedOut });
};
child.on("error", () => end(-1));
child.on("exit", (code) => end(code ?? -1));
