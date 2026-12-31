// Updates a zip package in place. The launcher serves this to the page, which shows the button.
// Run by itself, it swaps the folders once the app has closed: node update.mjs <folder> <process id>
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";

const windows = process.platform === "win32";
const LATEST = process.env.RESEARCH_RELEASE_URL ?? "https://api.github.com/repos/zynind/Research-Orchestrator/releases/latest";
const NAME = "Research-Orchestrator";
const node = windows ? "node.exe" : "node";
/** Everything about an update under way is here, on the same disk, so that a swap is only a rename. */
const staging = (root) => join(root, ".update");

async function newest(target) {
  const response = await fetch(LATEST, { headers: { "User-Agent": NAME }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
  const { tag_name: version, assets } = await response.json();
  const asset = assets.find(({ name }) => name === `${NAME}-${target}.zip`);
  return asset === undefined ? null : { version, url: asset.browser_download_url, size: asset.size, digest: asset.digest };
}

async function download({ url, size, digest }, root, onPercent) {
  const folder = staging(root);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder);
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
  const actions = {
    "GET /": async () => {
      // A person who keeps the app open for days hears of a new version too. The page asks hourly.
      if (state.step === "idle" || state.step === "failed") latest = await newest(target).catch(() => latest);
    },
    "POST /download": async () => {
      if (latest === null || state.step === "downloading" || state.step === "ready") return;
      state = { step: "downloading", percent: 0 };
      download(latest, root, (percent) => (state = { step: "downloading", percent })).then(
        () => (state = { step: "ready" }),
        (error) => (state = { step: "failed", error: error.message }),
      );
    },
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
    await action();
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ version, latest: latest?.version ?? null, url: latest?.url ?? null, ...state }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, token }));
  // What an update left behind. Its folder is large, so this does not hold up the start.
  if (existsSync(staging(root))) setTimeout(() => rmSync(staging(root), { recursive: true, force: true, maxRetries: 5 }), 30_000).unref();
}

/** Whether an update just opened the app again: its page is still open. */
export function afterUpdate(root) {
  const mark = join(staging(root), "reopened.txt");
  const found = existsSync(mark);
  rmSync(mark, { force: true });
  return found;
}

/** Puts the new version in place, or leaves everything as it was. */
async function swap(root) {
  const fresh = join(staging(root), NAME);
  const old = join(staging(root), "old");
  mkdirSync(old, { recursive: true });
  // A virus scanner or a program that is still closing may hold a file for a moment.
  const move = async (from, to) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return renameSync(from, to);
      } catch (error) {
        if (attempt === 40) throw error;
        await sleep(500);
      }
    }
  };
  const moved = [];
  try {
    // Only what a package holds. Anything a person put in the folder stays where it is.
    for (const name of readdirSync(fresh)) {
      if (existsSync(join(root, name))) {
        await move(join(root, name), join(old, name));
        moved.push([join(old, name), join(root, name)]);
      }
      await move(join(fresh, name), join(root, name));
      moved.push([join(root, name), join(fresh, name)]);
    }
  } catch (error) {
    for (const [from, to] of moved.reverse()) await move(from, to);
    throw error;
  }
  // The environments of earlier studies use the Python they were made with.
  const pythons = join(old, "tools/python");
  if (existsSync(pythons))
    for (const name of readdirSync(pythons))
      if (!existsSync(join(root, "tools/python", name))) renameSync(join(pythons, name), join(root, "tools/python", name));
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
  writeFileSync(join(staging(root), "reopened.txt"), "");
  const options = { cwd: root, detached: true, stdio: "ignore" };
  const [command, args] = windows
    ? [join(process.env.SystemRoot, "System32/cmd.exe"), ["/d", "/c", "start", "Research Orchestrator", "cmd", "/d", "/c", ".\\Open-Windows.bat"]]
    : process.platform === "linux" ? inTerminal(join(root, "Open-Linux.sh"))
    : process.env.RESEARCH_NO_WINDOW ? [join(root, "Open-Mac.command"), []] : ["/usr/bin/open", [join(root, "Open-Mac.command")]];
  spawn(command, args, options).unref();
}

if (import.meta.main) await apply(process.argv[2], Number(process.argv[3]));
