// Checks what changed since the base (default: origin/main): node scripts/check.ts [base]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";

import { unchangedFromUpstream, upstreamText } from "./upstream.ts";

const root = join(import.meta.dirname, "..");
const t3 = join(root, "t3code");
const git = (...args: ReadonlyArray<string>) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 2 ** 28, stdio: ["ignore", "pipe", "ignore"] });

function baseCommit(): string {
  try {
    return git("merge-base", "HEAD", process.argv[2] ?? "origin/main").trim();
  } catch {
    return "HEAD";
  }
}

const base = baseCommit();
const changed = [
  ...new Set([
    ...git("diff", "--name-only", "-z", "--diff-filter=d", base).split("\0"),
    ...git("ls-files", "-z", "--others", "--exclude-standard").split("\0"),
  ]),
].filter(Boolean);
const edited = new Set(git("diff", "--name-only", "-z").split("\0"));
const isUpstream = unchangedFromUpstream();
const app = changed
  .filter((file) => file.startsWith("t3code/"))
  .map((file) => file.slice("t3code/".length))
  .filter((file) => edited.has(`t3code/${file}`) || !isUpstream(file));
const code = app.filter((file) => /\.(ts|tsx)$/.test(file) && existsSync(join(t3, file)));

const wantedNode = (JSON.parse(readFileSync(join(t3, "package.json"), "utf8")) as { engines: { node: string } }).engines.node;
if (Number.parseInt(process.versions.node) < Number.parseInt(wantedNode)) {
  console.warn(`T3 Code is tested with Node ${wantedNode}. Some of its tests fail on this Node ${process.versions.node}.`);
}

const failed: Array<string> = [];
function run(name: string, command: string, args: ReadonlyArray<string>, cwd: string, fix = "") {
  console.log(`\n> ${name}`);
  const { status } = spawnSync(process.execPath, [command, ...args], {
    cwd, stdio: "inherit", env: { ...process.env, PATH: `${join(t3, "node_modules/.bin")}${delimiter}${process.env.PATH}` },
  });
  if (status !== 0) failed.push(fix === "" ? name : `${name}: ${fix}`);
}
const vp = join(t3, "node_modules/vite-plus/bin/vp");
const tsgo = join(t3, "node_modules/@effect/tsgo/dist/effect-tsgo.cjs");

run("T3 Code apart from Research", join(root, "scripts/upstream.ts"), ["check"], root);
// In groups, one after the other: a command line has a limit on Windows, and a type check needs memory.
for (let at = 0; at < code.length; at += 150) {
  run("format, lint, and types", tsgo, ["vp", "check", ...code.slice(at, at + 150)], t3, "`pnpm exec vp fmt <files>` fixes the format");
}
if (code.some((file) => /^(apps\/web|packages\/(shared|client-runtime))\/src\//.test(file))) {
  run("translations", "node_modules/gt/bin/main.js", ["generate", "--check"], join(t3, "apps/web"),
    "in t3code, run `pnpm --filter @t3tools/web run i18n:generate` and `pnpm exec vp fmt apps/web/src/i18n/translations`");
}
/** Texts of Research added since the base that no language has translated: a new catalog entry starts out in English. */
function untranslated(): ReadonlyArray<string> {
  const folder = "t3code/apps/web/src/i18n/translations";
  const read = (text: string) => new Map(Object.entries(JSON.parse(text) as Record<string, unknown>).map(([key, value]) => [key, JSON.stringify(value)]));
  const catalogs = new Map(readdirSync(join(root, folder)).map((file) => [file, read(readFileSync(join(root, folder, file), "utf8"))]));
  const english = catalogs.get("en.json")!;
  catalogs.delete("en.json");
  const before = read(git("show", `${base}:${folder}/en.json`));
  const theirs = read(upstreamText(`${folder.slice("t3code/".length)}/en.json`));
  return [...english].filter(([key, text]) => !before.has(key) && !theirs.has(key) && [...catalogs.values()].every((catalog) => catalog.get(key) === text)).map(([, text]) => text);
}
if (app.includes("apps/web/src/i18n/translations/en.json")) {
  const missing = untranslated();
  if (missing.length > 0) failed.push(`translations: ${missing.length} new texts are in English in every language of apps/web/src/i18n/translations:\n  ${missing.slice(0, 20).join("\n  ")}`);
}
const tests = new Set(
  code.map((file) => file.replace(/(\.test)?\.tsx?$/, ".test.ts")).filter((file) => existsSync(join(t3, file))),
);
if (code.some((file) => file.startsWith("apps/web/src/"))) tests.add("apps/web/src/reactCompilerCoverage.test.ts");
if (tests.size > 0) run("tests of the changed files", vp, ["test", "run", ...tests], t3);
if (changed.some((file) => file.startsWith("workflows/"))) {
  run("research workflow", "--test", ["workflows/research/lib.test.ts", "workflows/research/flow.test.ts"], root);
}
if (changed.some((file) => file.startsWith("scripts/"))) run("MCP server", "--test", ["scripts/mcp.test.ts", "scripts/control.test.ts"], root);

console.log(failed.length === 0 ? `\nAll checks passed for ${changed.length} changed files.` : `\nFailed:\n- ${failed.join("\n- ")}`);
process.exitCode = failed.length === 0 ? 0 : 1;
