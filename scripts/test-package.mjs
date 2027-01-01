// Opens a zip from package.ts the way a new user does, on a computer with nothing installed:
//   node scripts/test-package.mjs <zip> <folder for screenshots> [--new-user]
// Needs `playwright` in the working folder. --new-user: no agent is on the computer, so the app must offer them.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const [zip, shots] = process.argv.slice(2, 4).map((path) => resolve(path));
const windows = process.platform === "win32";
const system32 = windows ? join(process.env.SystemRoot, "System32") : "";
const work = mkdtempSync(join(tmpdir(), "rt-"));
mkdirSync(shots, { recursive: true });
const run = (command, args, env = {}) => {
  const done = spawnSync(command, args, { cwd: work, encoding: "utf8", env: { ...process.env, ...env } });
  assert.equal(done.status, 0, `${command} ${args.join(" ")}\n${done.error ?? ""}${done.stdout}${done.stderr}`);
  return done.stdout;
};

if (windows) run(join(system32, "tar.exe"), ["-xf", zip]);
else run("unzip", ["-q", zip]);
const app = join(work, "Research-Orchestrator");
const longest = readdirSync(app, { recursive: true }).reduce((a, b) => (a.length > b.length ? a : b));
console.log(`Longest path: ${longest.length} characters. In the folder: ${readdirSync(app).join(", ")}`);
// Windows Explorer cannot extract paths over 260 characters.
assert.ok(longest.length < 190, longest);

const tool = (name) => join(app, "tools", windows ? `${name}.exe` : name);
writeFileSync(join(work, "a.tex"), "\\documentclass{article}\\usepackage{booktabs,amsmath,hyperref}\\begin{document}a $x$\\end{document}");
run(tool("tectonic"), ["--only-cached", "a.tex"], { TECTONIC_CACHE_DIR: join(app, "tools/latex") });
console.log(run(tool("uv"), ["run", "--offline", "--no-project", "--python-preference", "only-managed", "python", "-c", "import sys; print('Python', sys.version)"],
  { UV_PYTHON_INSTALL_DIR: join(app, "tools/python") }).trim());

const own = join(app, "version.json");
let released;
let releases;
if (existsSync(own)) {
  const { version, target } = JSON.parse(readFileSync(own, "utf8"));
  released = version;
  writeFileSync(own, JSON.stringify({ version: "2000-01-01", target }));
  writeFileSync(join(app, "my-notes.txt"), "mine");
  const digest = `sha256:${createHash("sha256").update(readFileSync(zip)).digest("hex")}`;
  const { size } = statSync(zip);
  releases = createServer((request, response) => {
    if (request.url === "/zip") return createReadStream(zip).pipe(response);
    const name = `Research-Orchestrator-${target}.zip`;
    response.end(JSON.stringify({ assets: [{ name, label: version, size, digest, browser_download_url: `http://127.0.0.1:${releases.address().port}/zip` }] }));
  });
  await new Promise((done) => releases.listen(0, "127.0.0.1", done));
}

// An experiment that outlives the update, as the workflow starts one: from the app's own programs, by a
// process that is then stopped as the app is. It imports a module only at the end, after the update.
const runs = join(work, "runs");
let experiment;
if (releases) {
  mkdirSync(runs);
  const go = join(work, "go");
  writeFileSync(join(work, "long.py"), `import os, time\nwhile not os.path.exists(${JSON.stringify(go)}): time.sleep(0.5)\nimport sqlite3, json\nopen(${JSON.stringify(join(runs, "done.txt"))}, "w").write("done")\n`);
  writeFileSync(join(runs, "spec.json"), JSON.stringify({
    command: `"${tool("uv")}" run --offline --no-project --python-preference only-managed python long.py`, cwd: work, runDir: runs, attempt: 1, maxHours: 1,
  }));
  const starter = `const { spawn } = require("node:child_process");
    spawn(process.execPath, [${JSON.stringify(join(app, "workflows/research/runner.mjs"))}, ${JSON.stringify(join(runs, "spec.json"))}], { detached: true, stdio: "ignore" }).unref();
    const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    console.log(other.pid); setInterval(() => {}, 1000); process.on("SIGTERM", () => { other.kill(); process.exit(); });`;
  const parent = spawn(tool("node"), ["-e", starter], { env: { ...process.env, UV_PYTHON_INSTALL_DIR: join(app, "tools/python") }, stdio: ["ignore", "pipe", "inherit"] });
  const other = Number(await new Promise((done) => parent.stdout.once("data", done)));
  const status = () => (existsSync(join(runs, "status.json")) ? JSON.parse(readFileSync(join(runs, "status.json"), "utf8")) : {});
  while (status().status !== "running") await sleep(200);
  await sleep(3_000);
  const { stopApp } = await import(pathToFileURL(join(app, "scripts/update.mjs")));
  await stopApp(parent.pid);
  await sleep(2_000);
  assert.throws(() => process.kill(other, 0), "The app's other programs are stopped");
  experiment = async () => {
    assert.equal(status().status, "running", "The experiment ran through the update");
    writeFileSync(go, "");
    for (let waited = 0; status().status === "running" && waited < 60; waited++) await sleep(500);
    assert.deepEqual([status().status, status().exitCode, existsSync(join(runs, "done.txt"))], ["ended", 0, true]);
    console.log("An experiment ran on through the update.");
  };
}

/** Uses the tool of an agent outside the app. Not spawnSync: the app may ask this process for the newest release meanwhile. */
const outside = async (name) => {
  const client = spawn(join(app, "tools", windows ? "node.exe" : "node"), [join(app, "scripts/mcp.mjs")], { env, timeout: 200_000 });
  let [said, problems] = ["", ""];
  client.stdout.on("data", (text) => (said += text));
  client.stderr.on("data", (text) => (problems += text));
  client.stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } })}\n`);
  await new Promise((done) => client.on("close", done));
  const { result } = JSON.parse(said || assert.fail(`No answer from the MCP server.\n${problems}`));
  assert.ok(!result.isError, result.content[0].text);
  return result.content[0].text;
};

let log = "";
const env = {
  ...process.env, RESEARCH_PORT: "5797", RESEARCH_DATA: join(work, "data"), RESEARCH_NO_WINDOW: "1",
  ...(releases ? { RESEARCH_RELEASE_URL: `http://127.0.0.1:${releases.address().port}/latest` } : {}),
  PATH: windows ? [system32, process.env.SystemRoot, join(system32, "WindowsPowerShell/v1.0")].join(";") : "/usr/bin:/bin:/usr/sbin:/sbin",
};
const child = windows
  ? spawn(join(system32, "cmd.exe"), ["/d", "/c", join(app, "Open-Windows.bat"), "--no-browser"], { env: { ...env, Path: env.PATH }, cwd: work })
  : spawn(join(app, process.platform === "linux" ? "Open-Linux.sh" : "Open-Mac.command"), ["--no-browser"], { env, cwd: work, detached: true });
for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (log += data));
// An update opens the app again as another process, so the port tells which one it is.
const stop = () => {
  const found = windows
    ? spawnSync("powershell", ["-NoProfile", "-Command", "(Get-NetTCPConnection -State Listen -LocalPort 5797).OwningProcess"], { encoding: "utf8" })
    : spawnSync("lsof", ["-ti", "tcp:5797", "-sTCP:LISTEN"], { encoding: "utf8" });
  for (const pid of found.stdout.match(/\d+/g) ?? []) {
    if (windows) spawnSync(join(system32, "taskkill.exe"), ["/pid", pid, "/T", "/F"]);
    else process.kill(Number(pid), "SIGTERM");
  }
};

try {
  const started = Date.now();
  let link;
  while (!(link = log.match(/Sign-in link: (\S+)/)?.[1])) {
    assert.ok(child.exitCode === null && Date.now() - started < 120_000, `The app did not start.\n${log}`);
    await sleep(500);
  }
  console.log(`Opened after ${Math.round((Date.now() - started) / 1000)} seconds.`);
  const { chromium } = createRequire(join(process.cwd(), "x.js"))("playwright");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(link);
  // What the agent of the Control center uses.
  const control = windows
    ? spawnSync(join(system32, "cmd.exe"), ["/d", "/c", join(app, "tools/research-app.cmd"), "list"], { encoding: "utf8" })
    : spawnSync(join(app, "tools/research-app"), ["list"], { encoding: "utf8" });
  assert.equal(control.status, 0, `${control.stdout}${control.stderr}`);
  if (process.argv.includes("--new-user")) {
    await page.getByRole("heading", { name: "Welcome" }).waitFor({ timeout: 60_000 });
    await page.screenshot({ path: join(shots, "1-welcome.png") });
    const installs = page.getByRole("button", { name: "Install", exact: true });
    assert.equal(await installs.count(), 3, "Claude, Codex, and Gemini are offered");
    // All at once. Each is ready when its button to sign in can be used, which it cannot during the install.
    for (let left = 3; left > 0; left--) await installs.first().click();
    await sleep(3_000);
    await page.screenshot({ path: join(shots, "2-installing.png") });
    const signIns = page.getByRole("button", { name: /^Sign in/, disabled: false });
    const from = Date.now();
    while ((await signIns.count()) < 3 && Date.now() - from < 300_000) await sleep(1_000);
    await page.screenshot({ path: join(shots, "3-sign-in.png") });
    assert.equal(await signIns.count(), 3, (await page.locator("body").innerText()).slice(0, 2_000));
    console.log(`Claude, Codex, and Gemini were installed after ${Math.round((Date.now() - from) / 1000)} seconds.`);
  } else {
    await page.getByRole("heading", { name: /New research|Welcome/ }).waitFor({ timeout: 60_000 });
    await page.screenshot({ path: join(shots, "1.png") });
  }
  if (existsSync(own)) {
    // The zip under test plays the newest release of an app that says it is an old one.
    // The notification opens what the button in the sidebar opens.
    await page.getByRole("region", { name: "Notifications" }).getByRole("button", { name: "Update" }).click();
    const popup = page.getByRole("dialog").filter({ hasText: "settings stay" });
    await popup.waitFor();
    await page.screenshot({ path: join(shots, "4-update.png") });
    await popup.getByRole("button", { name: "Update", exact: true }).click();
    await popup.getByRole("button", { name: "Restart to update" }).click({ timeout: 180_000 });
    const reloaded = page.waitForEvent("load", { timeout: 180_000 });
    const from = Date.now();
    await reloaded.catch((error) => {
      const left = join(app, ".update");
      console.log(`The app did not open again.\n${log}\n${existsSync(left) ? readdirSync(left).join(", ") : "Nothing in .update"}`);
      throw error;
    });
    await page.getByRole("heading", { name: /New research|Welcome/ }).waitFor({ timeout: 60_000 });
    assert.equal(JSON.parse(readFileSync(own, "utf8")).version, released, "The new version is in place");
    assert.equal(readFileSync(join(app, "my-notes.txt"), "utf8"), "mine", "A person's own file stays");
    await page.screenshot({ path: join(shots, "5-updated.png") });
    await page.goto(new URL("/settings/research", page.url()).href);
    await page.getByText(released, { exact: false }).first().waitFor({ timeout: 30_000 });
    await page.screenshot({ path: join(shots, "6-version.png") });
    await experiment();
    console.log(`Updated and open again after ${Math.round((Date.now() - from) / 1000)} seconds.`);
  }
  const seen = JSON.parse(await outside("app_status"));
  assert.deepEqual([seen.open, seen.agents.length], [true, 3]);
  assert.match(await outside("writing_guide"), /Plan it first/);
  assert.deepEqual(errors, []);
  await browser.close();
  assert.match(await outside("restart_app"), /runs again/);
  assert.match(await outside("close_app"), /is closed/);
  assert.equal(JSON.parse(await outside("app_status")).open, false);
  console.log("An agent outside the app can see, restart, and close it.");
  console.log("The package works.");
} finally {
  stop();
}
process.exit(0);
