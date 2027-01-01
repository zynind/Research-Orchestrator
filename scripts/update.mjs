// Updates a zip package in place. The launcher serves this to the page, which shows the button.
// Run by itself, it swaps the folders once the app has closed: node update.mjs <folder> <process id>
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";

const windows = process.platform === "win32";
// A release gets the zip of each kind of computer as it is ready. This one always has the newest of every kind, and its label is its version.
const LATEST = process.env.RESEARCH_RELEASE_URL ?? "https://api.github.com/repos/zynind/Research-Orchestrator/releases/tags/newest";
const NAME = "Research-Orchestrator";
const node = windows ? "node.exe" : "node";
/** Everything about an update under way is here, on the same disk, so that a swap is only a rename. */
const staging = (root) => join(root, ".update");

/** Removes what updates left behind, apart from programs that an experiment still uses. */
function clean(root) {
  if (!existsSync(staging(root))) return;
  for (const name of readdirSync(staging(root)))
    try {
      rmSync(join(staging(root), name), { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // The next start or update tries again.
    }
}

async function newest(target) {
  const response = await fetch(LATEST, { headers: { "User-Agent": NAME }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
  const { assets } = await response.json();
  const asset = assets.find(({ name }) => name === `${NAME}-${target}.zip`);
  // While a zip is replaced it is gone for a moment. What was known before stays.
  if (!asset?.label) throw new Error("There is no zip for this computer now.");
  return { version: asset.label, url: asset.browser_download_url, size: asset.size, digest: asset.digest };
}

async function download({ url, size, digest }, root, onPercent) {
  const folder = staging(root);
  clean(root);
  mkdirSync(folder, { recursive: true });
  const zip = join(folder, "new.zip");
  const response = await fetch(url, { headers: { "User-Agent": NAME } });
  if (!response.ok) throw new Error(`The download answered ${response.status}.`);
  const hash = createHash("sha256");
  let done = 0;
  await pipeline(
    Readable.fromWeb(response.body),
    new Transform({
      transform(chunk, _encoding, next) {
        hash.update(chunk);
        done += chunk.length;
        onPercent(Math.min(99, Math.floor((done / size) * 100)));
        next(null, chunk);
      },
    }),
    createWriteStream(zip),
  );
  if (`sha256:${hash.digest("hex")}` !== digest) throw new Error("The download is damaged.");
  const [command, args] = windows
    ? [join(process.env.SystemRoot, "System32/tar.exe"), ["-xf", zip, "-C", folder]]
    : ["unzip", ["-q", zip, "-d", folder]];
  // Not spawnSync: the page asks for the progress meanwhile.
  await new Promise((resolve, reject) =>
    spawn(command, args, { stdio: "ignore", windowsHide: true })
      .on("error", () => reject(new Error(`This computer has no ${command}. Install it, then update again.`)))
      .on("exit", (code) => (code === 0 ? resolve() : reject(new Error("The zip could not be extracted. Is the disk full?")))),
  );
  rmSync(zip);
}

/**
 * Answers the app's own page: what is installed, what is newest, and how far an update is.
 * `file` tells the page where to ask. `close` stops the app before the folders are swapped.
 */
export async function serveUpdates({ root, file, origins, close }) {
  const { version, target } = JSON.parse(readFileSync(join(root, "version.json"), "utf8"));
  const token = randomBytes(24).toString("hex");
  const failure = join(staging(root), "failed.txt");
  let state = existsSync(failure) ? { step: "failed", error: readFileSync(failure, "utf8") } : { step: "idle" };
  let latest = null;
  let asked = 0;
  const look = async () => {
    asked = Date.now();
    latest = await newest(target).catch(() => latest);
  };
  const actions = {
    "GET /": async () => {
      // A person who keeps the app open for days hears of a new version too. GitHub answers 60 questions an hour, so many pages share one answer.
      if ((state.step !== "idle" && state.step !== "failed") || Date.now() - asked < 120_000) return;
      await look();
    },
    // Someone asks for the update now.
    "POST /check": async () => {
      if (state.step === "idle" || state.step === "failed") await look();
    },
    "POST /download": async () => {
      if (latest === null || state.step === "downloading" || state.step === "ready") return;
      state = { step: "downloading", percent: 0 };
      download(latest, root, (percent) => (state = { step: "downloading", percent })).then(
        () => (state = { step: "ready" }),
        (error) => (state = { step: "failed", error: error.message }),
      );
    },
    "POST /connect": async () => ({ agents: (await import("./connect.mjs")).connect() }),
    "POST /restart": async () => {
      if (state.step !== "ready") return;
      state = { step: "restarting" };
      // From a folder of its own, as neither the old nor the new one can be moved while it runs.
      const helper = mkdtempSync(join(tmpdir(), "research-update-"));
      copyFileSync(process.execPath, join(helper, node));
      copyFileSync(import.meta.filename, join(helper, "update.mjs"));
      setTimeout(async () => {
        await close();
        spawn(join(helper, node), [join(helper, "update.mjs"), root, String(process.pid)], {
          cwd: helper, detached: true, stdio: "ignore", windowsHide: true,
        }).unref();
        process.exit(0);
      }, 500);
    },
  };
  const server = createServer(async (request, response) => {
    const { origin } = request.headers;
    const allowed = origins.includes(origin);
    if (allowed) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Access-Control-Allow-Headers", "authorization");
    }
    if (request.method === "OPTIONS") return response.writeHead(204).end();
    const action = actions[`${request.method} ${request.url}`];
    if (!allowed || action === undefined || request.headers.authorization !== `Bearer ${token}`) return response.writeHead(403).end();
    const more = await action();
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ version, latest: latest?.version ?? null, url: latest?.url ?? null, ...state, ...more }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, token }));
  // What an update left behind. Its folder is large, so this does not hold up the start.
  setTimeout(() => state.step === "idle" && clean(root), 30_000).unref();
}

/** Whether an update just opened the app again: its page is still open. */
export function afterUpdate(root) {
  const mark = join(staging(root), "reopened.txt");
  const found = existsSync(mark);
  rmSync(mark, { force: true });
  return found;
}

/** Puts the new version in place, or leaves everything as it was. An experiment may be running meanwhile. */
async function swap(root) {
  const fresh = join(staging(root), NAME);
  const old = join(staging(root), `old-${Date.now()}`);
  mkdirSync(old, { recursive: true });
  const moved = [];
  // A virus scanner or a program that is still closing may hold a file for a moment.
  const move = async (from, to, attempts = 40) => {
    for (let attempt = 1; ; attempt++) {
      try {
        renameSync(from, to);
        return moved.push([to, from]);
      } catch (error) {
        if (attempt === attempts) throw error;
        await sleep(500);
      }
    }
  };
  const folder = (path) => existsSync(path) && statSync(path).isDirectory();
  const replace = async (path) => {
    const [from, to, aside] = [join(fresh, path), join(root, path), join(old, path)];
    // Studies run with the Python they were made with, and one that runs still reads its files.
    if (dirname(path) === join("tools", "python") && existsSync(to)) return;
    // Windows moves a program that runs, but not a folder that holds one.
    const apart = path === "tools" || path === join("tools", "python");
    if (existsSync(to)) {
      const whole = !apart && (await move(to, aside, folder(to) ? 6 : 40).then(() => true, (error) => {
        if (!folder(to) || !folder(from)) throw error;
        return false;
      }));
      if (!whole) {
        mkdirSync(aside, { recursive: true });
        const names = readdirSync(from);
        if (path !== join("tools", "python"))
          for (const name of readdirSync(to)) if (!names.includes(name)) await move(join(to, name), join(aside, name));
        for (const name of names) await replace(join(path, name));
        return;
      }
    }
    await move(from, to);
  };
  try {
    // Only what a package holds. Anything a person put in the folder stays where it is.
    for (const name of readdirSync(fresh)) await replace(name);
  } catch (error) {
    for (const [from, to] of [...moved].reverse()) await move(from, to);
    throw error;
  }
}

/** Stops the app with the programs it started, except the experiments: the app finds those again. */
export async function stopApp(pid) {
  if (!windows) return process.kill(pid, "SIGTERM");
  // Windows leaves the programs of a stopped program running, and they hold files of the app.
  const shell = join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const { stdout } = spawnSync(
    shell,
    ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, [int]($_.CommandLine -like '*runner.mjs*') }"],
    { encoding: "utf8", windowsHide: true },
  );
  const all = (stdout ?? "").split(/\r?\n/).map((line) => line.split(" ").map(Number)).filter((line) => line.length === 3);
  const stop = [pid];
  for (const parent of stop)
    for (const [child, of, experiment] of all)
      if (of === parent && !experiment && child !== process.pid && !stop.includes(child)) stop.push(child);
  spawnSync("taskkill", [...stop.flatMap((each) => ["/pid", String(each)]), "/F"], { stdio: "ignore", windowsHide: true });
}

/** Closing its window stops the app, so it gets one. Each Linux desktop has its own terminal. */
function inTerminal(script) {
  const terminals = [
    ["xdg-terminal-exec"], ["x-terminal-emulator", "-e"], ["gnome-terminal", "--"], ["ptyxis", "--"], ["kgx", "-e"],
    ["konsole", "-e"], ["xfce4-terminal", "-x"], ["xterm", "-e"],
  ];
  const found = process.env.RESEARCH_NO_WINDOW
    ? undefined
    : terminals.find(([name]) => spawnSync("which", [name], { stdio: "ignore" }).status === 0);
  return found === undefined ? [script, []] : [found[0], [...found.slice(1), script]];
}

/** Opens the app in its own window. */
export function open(root) {
  const options = { cwd: root, detached: true, stdio: "ignore" };
  const [command, args] = windows
    ? [join(process.env.SystemRoot, "System32/cmd.exe"), ["/d", "/c", "start", "Research Orchestrator", "cmd", "/d", "/c", ".\\Open-Windows.bat"]]
    : process.platform === "linux" ? inTerminal(join(root, "Open-Linux.sh"))
    : process.env.RESEARCH_NO_WINDOW ? [join(root, "Open-Mac.command"), []] : ["/usr/bin/open", [join(root, "Open-Mac.command")]];
  spawn(command, args, options).unref();
}
/** Opens it again for a person whose page is still there. */
export function reopen(root) {
  mkdirSync(staging(root), { recursive: true });
  writeFileSync(join(staging(root), "reopened.txt"), "");
  open(root);
}

async function apply(root, launcher) {
  const running = () => {
    try {
      return process.kill(launcher, 0);
    } catch {
      return false;
    }
  };
  while (running()) await sleep(200);
  // The window of the old app still reads its last lines from Open-Windows.bat.
  await sleep(2_000);
  try {
    await swap(root);
  } catch (error) {
    writeFileSync(join(staging(root), "failed.txt"), error.message);
  }
  reopen(root);
}

if (import.meta.main) await apply(process.argv[2], Number(process.argv[3]));
