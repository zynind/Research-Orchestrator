// Opens Research Orchestrator: installs and builds it when needed, starts it, and opens the browser.
// Called by Open-Windows.bat, Open-Mac.command, and Open-Linux.sh, which pass these options on:
//   --rebuild     build again, after changes to t3code/ that are not committed
//   --dev         run straight from the code
//   --no-browser  print the sign-in link instead
//   --build-only  stop after the build
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = join(import.meta.dirname, "..");
const option = (name) => process.argv.includes(`--${name}`);
const windows = process.platform === "win32";
// A zip package carries the built app; in the repo the build is inside t3code.
const packaged = existsSync(join(root, "app"));
const server = join(root, packaged ? "app" : "t3code/apps/server", "dist/bin.mjs");
// A package's data holds credentials, so it stays outside a folder that may be shared again.
const data =
  process.env.RESEARCH_DATA ?? (packaged ? join(homedir(), ".research-orchestrator") : join(root, ".t3-dev"));
const port = process.env.RESEARCH_PORT ?? "5733";
const url = `http://127.0.0.1:${port}`;

const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
// Agent CLI installers put their programs here, which PATH may not include.
const extra = [join(homedir(), ".local/bin"), ...(windows ? [] : ["/opt/homebrew/bin", "/usr/local/bin"])];
const env = {
  ...process.env,
  T3CODE_WORKFLOWS: join(root, "workflows"),
  // A study's threads are long, and a small window in the person's own Claude settings makes them
  // compact until they fail. Claude Code lowers this to the model's own limit.
  CLAUDE_CODE_AUTO_COMPACT_WINDOW: process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? "500000",
  // A package brings Python and the LaTeX packages, so that a study does not download them first.
  ...(packaged ? { UV_PYTHON_INSTALL_DIR: join(root, "tools/python"), TECTONIC_CACHE_DIR: join(root, "tools/latex") } : {}),
  [pathKey]: [join(root, "tools"), process.env[pathKey], ...extra].filter(Boolean).join(delimiter),
};

// Started from PowerShell 7, this names modules that the PowerShell in Windows cannot load, and the
// installer of Claude Code runs in that one. Without it, each finds its own.
for (const key of Object.keys(env)) if (key.toUpperCase() === "PSMODULEPATH") delete env[key];

const answers = async () => {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2_000) })).ok;
  } catch {
    return false;
  }
};

/** Whether the app that answers uses our data. Another copy, such as a zip beside the repo, does not know our links. */
function isOurs() {
  try {
    const { pid, port: used } = JSON.parse(readFileSync(join(data, "userdata/server-runtime.json"), "utf8"));
    return String(used) === port && process.kill(pid, 0);
  } catch {
    return false;
  }
}

function show(link) {
  if (option("no-browser")) console.log(`Sign-in link: ${link}`);
  else if (windows) spawn("rundll32", ["url.dll,FileProtocolHandler", link], { stdio: "ignore" });
  else
    spawn(process.platform === "linux" ? "xdg-open" : "open", [link], { stdio: "ignore" })
      .on("error", () => console.log(`Open this address in your browser:\n${link}`));
}

function openBrowser() {
  const made = spawnSync(
    process.execPath,
    [server, "auth", "pairing", "create", "--base-dir", data, "--base-url", url, "--ttl", "15m"],
    { env, encoding: "utf8", windowsHide: true },
  );
  const link = `${made.stdout}${made.stderr}`.match(/http:\/\/127\.0\.0\.1:\d+\/pair\S*/)?.[0];
  if (!link) throw new Error(`Could not create the sign-in link.\n${made.stdout}${made.stderr}`);
  show(link);
}

/** Runs a step in t3code/ and stops when it fails. */
function step(title, command, args) {
  console.log(`\n${title}...`);
  const { status, error } = spawnSync(command, args, {
    cwd: join(root, "t3code"), stdio: "inherit",
    env: { ...env, [pathKey]: [join(root, "t3code/node_modules/.bin"), dirname(process.execPath), env[pathKey]].join(delimiter) },
  });
  if (status === 0) return;
  console.error(`\n${title} failed. ${error?.message ?? "The lines above say why."}`);
  process.exit(1);
}

async function install() {
  const { fetchPnpm } = await import("./tools.mjs");
  // T3 Code's own install scripts would add its Git hook to this repo.
  step("Installing what the app needs (a few minutes the first time)", process.execPath,
    [await fetchPnpm(join(root, "tools")), "install", "--frozen-lockfile", "--ignore-scripts",
      // To make packages, only what the app and package.ts need: the phone app is most of the rest.
      ...(option("build-only") ? ["@t3tools/monorepo", "@t3tools/web...", "t3...", "@t3tools/scripts..."].flatMap((name) => ["--filter", name]) : [])]);
}

/** Builds the app when it is missing or t3code/ has another version than the last build. */
async function build() {
  const stamp = join(root, "t3code/apps/server/dist/built-from.txt");
  const version = spawnSync("git", ["rev-parse", "HEAD:t3code"], { cwd: root, encoding: "utf8" }).stdout?.trim() ?? "";
  const built = existsSync(stamp) ? readFileSync(stamp, "utf8") : null;
  if (existsSync(server) && (version === "" || built === version) && !option("rebuild")) return;
  await install();
  step("Building the app (about a minute)", process.execPath,
    ["node_modules/vite-plus/bin/vp", "run", "--filter", "@t3tools/web", "--filter", "t3", "build"]);
  writeFileSync(stamp, version);
}

if (option("build-only")) {
  await build();
} else if (await answers()) {
  console.log("The app is already running. Opening the browser...");
  if (isOurs()) openBrowser();
  else show(url);
} else if (option("dev")) {
  if (!existsSync(join(root, "t3code/node_modules"))) await install();
  step("Running from the code", process.execPath, ["scripts/dev-runner.ts", "dev", "--browser", "--home-dir", data]);
} else {
  if (!packaged) await build();
  const agents = { claude: "Claude Code", codex: "Codex", agy: "Antigravity" };
  const found = Object.keys(agents).filter(
    (name) => spawnSync(windows ? "where" : "which", [name], { env, stdio: "ignore" }).status === 0,
  );
  if (found.length === 0) console.log("\nNo Claude, Codex, or Gemini on this computer yet. The app helps you install one and sign in.\n");
  // One that is there but does not start would silently never take a turn.
  for (const name of found) {
    const { status, stderr, error } = spawnSync(name, ["--version"], {
      env, encoding: "utf8", shell: windows, windowsHide: true, timeout: 20_000,
    });
    if (status === 0) continue;
    const reason = stderr?.match(/^.*Error: .*$/m)?.[0] ?? error?.message ?? stderr?.trim().split("\n").at(-1);
    console.log(`\nNOTE: ${agents[name]} is installed but does not start, so research cannot use it.\n${reason}\n`);
  }
  // T3 Code leaves Gemini off, which hides that it is on this computer or can be installed.
  const settings = join(data, "userdata/settings.json");
  if (!existsSync(join(data, "userdata"))) {
    mkdirSync(dirname(settings), { recursive: true });
    writeFileSync(settings, JSON.stringify({ providerInstances: { antigravity: { driver: "antigravity", enabled: true } } }));
  }
  // tools/ comes first on the agents' PATH.
  const control = join(root, "tools/research-app");
  const quoted = `'${data.replaceAll("'", `'\\''`)}'`;
  // Some agents use Git Bash on Windows, which does not run a .cmd by its bare name.
  writeFileSync(control, `#!/bin/sh\nhere=$(dirname "$0")\nexec "$here/${windows ? "node.exe" : "node"}" "$here/../scripts/control.mjs" ${quoted} "$@"\n`);
  if (windows) writeFileSync(`${control}.cmd`, `@"%~dp0node.exe" "%~dp0..\\scripts\\control.mjs" "${data}" %*\r\n`);
  chmodSync(control, 0o755);
  const updates = packaged && existsSync(join(root, "version.json")) ? await import("./update.mjs") : null;
  const reopened = updates?.afterUpdate(root) ?? false;
  console.log("Starting the app. Keep this window open; close it to stop.\n");
  const child = spawn(
    process.execPath,
    [server, "serve", homedir(), "--host", "127.0.0.1", "--port", port, "--base-dir", data],
    { env, stdio: "inherit" },
  );
  let closing = false;
  child.on("exit", (code) => closing || process.exit(code ?? 0));
  const close = () =>
    new Promise((resolve) => {
      closing = true;
      child.on("exit", resolve);
      void updates.stopApp(child.pid);
    });
  await updates
    ?.serveUpdates({
      root, close, file: join(root, "app/dist/client/research-update.json"),
      origins: [url, url.replace("127.0.0.1", "localhost")],
    })
    .catch((error) => console.log(`Updates are not available: ${error.message}`));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill("SIGTERM"));
  for (let waited = 0; waited < 90 && !(await answers()); waited++) await sleep(1_000);
  try {
    if (!reopened) openBrowser();
  } catch (error) {
    console.error(error.message);
  }
}
