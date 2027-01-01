// Makes ready-to-use zips in release/: node scripts/package.ts [mac-arm64] [mac-x64] [win-x64] [linux-x64]
// Build the app first. Data, credentials, and research results are never included.
import { spawn } from "node:child_process";
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createStagePatchedDependencies, createStageWorkspaceConfig, resolveFffNativeDependencies,
} from "../t3code/scripts/build-desktop-artifact.ts";
import { selectCliRuntimeExternalDependencies } from "../t3code/scripts/lib/cli-external-packages.ts";
import { resolveCatalogDependencies } from "../t3code/scripts/lib/resolve-catalog.ts";
import { TARGETS, fetchPnpm, unpack } from "./tools.mjs";

const root = join(import.meta.dirname, "..");
const t3 = join(root, "t3code");
const dist = join(t3, "apps/server/dist");
const out = join(root, "release");
const YAML = createRequire(join(t3, "apps/server/package.json"))("yaml");
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

const PYTHON = "3.13.18";
type Target = keyof typeof TARGETS;

const run = (command: string, args: string[], cwd: string, env: Record<string, string> = {}) =>
  new Promise<void>((done, fail) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, ...env } });
    child.on("error", fail);
    child.on("exit", (code) => (code === 0 ? done() : fail(new Error(`${command} ${args[0]} failed (${code}).`))));
  });

/** The packages left out of the bundle, with their binaries for the target system. */
async function installExternals(into: string, { platform, arch }: (typeof TARGETS)[Target]) {
  const workspace = YAML.parse(readFileSync(join(t3, "pnpm-workspace.yaml"), "utf8"));
  const all = resolveCatalogDependencies(
    json(join(t3, "apps/server/package.json")).dependencies, workspace.catalog, "apps/server",
  );
  const dependencies = {
    ...selectCliRuntimeExternalDependencies(all as Record<string, string>),
    ...resolveFffNativeDependencies(platform, arch, String(all["@ff-labs/fff-node"])),
  };
  const patchedDependencies = createStagePatchedDependencies(workspace.patchedDependencies, dependencies);
  writeFileSync(join(into, "package.json"), JSON.stringify({ name: "research", private: true, type: "module", dependencies }));
  writeFileSync(
    join(into, "pnpm-workspace.yaml"),
    YAML.stringify({
      ...createStageWorkspaceConfig({
        platform, arch, patchedDependencies, allowBuilds: workspace.allowBuilds,
        overrides: resolveCatalogDependencies(workspace.overrides ?? {}, workspace.catalog, "apps/server") as Record<string, string>,
      }),
      nodeLinker: "hoisted",
    }),
  );
  cpSync(join(t3, "patches"), join(into, "patches"), { recursive: true });
  // Install scripts would build for this computer, not the target; every package ships prebuilt binaries.
  await run(process.execPath, [await fetchPnpm(join(root, "tools")), "install", "--prod", "--ignore-scripts"], into);

  const modules = join(into, "node_modules");
  const os = { mac: "darwin", win: "win32", linux: "linux" }[platform]!;
  const keepOnly = (dir: string, name: string) => {
    if (!existsSync(join(dir, name))) throw new Error(`${dir} has no binary for ${name}.`);
    for (const entry of readdirSync(dir)) if (entry !== name) rmSync(join(dir, entry), { recursive: true });
  };
  keepOnly(join(modules, "node-pty/prebuilds"), `${os}-${arch}`);
  const speech = join(modules, "onnxruntime-node/bin/napi-v6");
  // There is none for Intel Macs. Only the cleanup of dictated text uses it, and loads it then.
  if (existsSync(join(speech, os, arch))) {
    keepOnly(speech, os);
    keepOnly(join(speech, os), arch);
  } else rmSync(speech, { recursive: true });
  const helper = join(modules, `node-pty/prebuilds/${os}-${arch}/spawn-helper`);
  if (existsSync(helper)) chmodSync(helper, 0o755);
  for (const entry of ["pnpm-workspace.yaml", "pnpm-lock.yaml", "patches", "node_modules/.pnpm", "node_modules/.modules.yaml", "node_modules/.pnpm-workspace-state-v1.json"])
    rmSync(join(into, entry), { recursive: true, force: true });
  for (const entry of readdirSync(modules, { recursive: true, withFileTypes: true }))
    if (entry.name === ".bin") rmSync(join(entry.parentPath, entry.name), { recursive: true, force: true });
}

/** The LaTeX packages papers use, which Tectonic would otherwise download one by one over minutes. */
async function latexPackages(): Promise<string> {
  const folder = join(out, ".latex");
  const work = mkdtempSync(join(tmpdir(), "latex-"));
  const samples = join(root, "scripts/latex");
  const files = readdirSync(samples).filter((name) => name.endsWith(".tex"));
  const build = (file: string, ...args: string[]) =>
    run(join(root, "tools/tectonic"), [...args, "--outdir", work, join(samples, file)], work, { TECTONIC_CACHE_DIR: folder });
  try {
    // A download that breaks off goes on where it was. One that is complete needs no network.
    for (let attempt = 1; ; attempt++) {
      try {
        // One after the other, as they write to the same cache.
        if (attempt > 1 || !existsSync(folder)) for (const file of files) await build(file);
        await Promise.all(files.map((file) => build(file, "--only-cached")));
        return folder;
      } catch (error) {
        if (attempt === 5) throw error;
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function pack(target: Target, latex: Promise<string>) {
  const spec = TARGETS[target];
    const work = mkdtempSync(join(tmpdir(), "package-"));
  try {
    const stage = join(work, "Research-Orchestrator");
    const app = join(stage, "app");
    const tools = join(stage, "tools");
    mkdirSync(app, { recursive: true });
    mkdirSync(tools);
    cpSync(dist, join(app, "dist"), { recursive: true, filter: (path) => !path.endsWith(".map") });
    // update.mjs compares it with the newest release.
    if (process.env.RELEASE) writeFileSync(join(stage, "version.json"), JSON.stringify({ version: process.env.RELEASE, target }));
    cpSync(join(root, "workflows"), join(stage, "workflows"), { recursive: true, filter: (path) => !path.endsWith(".test.ts") });
    for (const file of ["app.mjs", "place.mjs", "update.mjs", "control.mjs", "connection.mjs", "mcp.mjs", "connect.mjs"])
      cpSync(join(root, "scripts", file), join(stage, "scripts", file));
    cpSync(join(t3, "apps/web/src/components/research/orchestrate.ts"), join(stage, "scripts/orchestrate.ts"));
    cpSync(join(t3, "LICENSE"), join(stage, "LICENSE-T3-Code.txt"));
    const launcher = { mac: "Open-Mac.command", win: "Open-Windows.bat", linux: "Open-Linux.sh" }[spec.platform]!;
    cpSync(join(root, launcher), join(stage, launcher));
    cpSync(join(root, "scripts/READ-ME-FIRST.txt"), join(stage, "READ-ME-FIRST.txt"));

    for (const name of ["node", "uv", "tectonic"])
      unpack(join(root, "bundled", target, `${name}${spec.platform === "win" ? ".zip" : ".tar.gz"}`), tools);
    if (spec.platform !== "win") for (const file of readdirSync(tools)) chmodSync(join(tools, file), 0o755);
    const system = { mac: "macos", win: "windows", linux: "linux" }[spec.platform];
    const python = `cpython-${PYTHON}-${system}-${spec.arch === "arm64" ? "aarch64" : "x86_64"}-${spec.platform === "linux" ? "gnu" : "none"}`;
    await run(join(root, "tools/uv"), ["python", "install", "--no-bin", "--install-dir", join(tools, "python"), python], work);
    await installExternals(app, spec);
    cpSync(await latex, join(tools, "latex"), { recursive: true });

    const zip = join(out, `Research-Orchestrator-${target}.zip`);
    rmSync(zip, { force: true });
    // The tar that ships with Windows makes zips. Git for Windows has one that does not.
    if (process.platform === "win32") await run(join(process.env.SystemRoot!, "System32/tar.exe"), ["-a", "-cf", zip, "Research-Orchestrator"], work);
    else await run("zip", ["-q", "-r", "-y", "-X", zip, "Research-Orchestrator"], work);
    console.log(zip);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const asked = process.argv.slice(2);
const unknown = asked.filter((name) => !(name in TARGETS));
if (unknown.length > 0) throw new Error(`Unknown: ${unknown.join(", ")}. Choices: ${Object.keys(TARGETS).join(", ")}.`);
if (process.platform === "win32" && asked.some((name) => name !== "win-x64"))
  throw new Error("Make the packages for Mac and Linux on one of those: a zip made on Windows loses the files' permission to run.");
if (!existsSync(join(dist, "client/index.html"))) throw new Error("Build the app first; see README.md.");
mkdirSync(out, { recursive: true });
const targets = (asked.length > 0 ? asked : process.platform === "win32" ? ["win-x64"] : Object.keys(TARGETS)) as Target[];
const latex = latexPackages();
await Promise.all(targets.map((target) => pack(target, latex)));
