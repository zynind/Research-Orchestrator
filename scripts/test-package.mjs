// Opens a zip from package.ts the way a new user does, on a computer with nothing installed:
//   node scripts/test-package.mjs <zip> <folder for screenshots> [--new-user]
// Needs `playwright` in the working folder. --new-user: no agent is on the computer, so the app must offer them.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

let log = "";
const env = {
  ...process.env, RESEARCH_PORT: "5797", RESEARCH_DATA: join(work, "data"),
  PATH: windows ? [system32, process.env.SystemRoot, join(system32, "WindowsPowerShell/v1.0")].join(";") : "/usr/bin:/bin:/usr/sbin:/sbin",
};
const child = windows
  ? spawn(join(system32, "cmd.exe"), ["/d", "/c", join(app, "Open-Windows.bat"), "--no-browser"], { env: { ...env, Path: env.PATH }, cwd: work })
  : spawn(join(app, "Open-Mac.command"), ["--no-browser"], { env, cwd: work, detached: true });
for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (log += data));
const stop = () =>
  windows ? spawnSync(join(system32, "taskkill.exe"), ["/pid", String(child.pid), "/T", "/F"]) : process.kill(-child.pid, "SIGTERM");

try {
  const started = Date.now();
  let link;
  while (!(link = log.match(/Sign-in link: (\S+)/)?.[1])) {
    assert.ok(child.exitCode === null && Date.now() - started < 120_000, `The app did not start.\n${log}`);
    await sleep(500);
  }
  console.log(`Opened after ${Math.round((Date.now() - started) / 1000)} seconds.`);
  // A released zip knows its version, or the app never tells that there is a newer one.
  if (process.env.GITHUB_REF_TYPE === "tag") {
    const own = await (await fetch(new URL("/research-version.json", link))).json();
    assert.equal(own.version, process.env.GITHUB_REF_NAME);
  }
  const { chromium } = createRequire(join(process.cwd(), "x.js"))("playwright");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(link);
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
  assert.deepEqual(errors, []);
  await browser.close();
  console.log("The package works.");
} finally {
  stop();
}
process.exit(0);
