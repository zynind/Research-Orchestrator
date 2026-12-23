// Makes ready-to-use zips in release/: node package.ts [mac-arm64] [mac-x64] [win-x64]
// Build the app first. Data, credentials, and research results are never included.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import {
  createStagePatchedDependencies, createStageWorkspaceConfig, resolveFffNativeDependencies,
} from "./t3code/scripts/build-desktop-artifact.ts";
import { selectCliRuntimeExternalDependencies } from "./t3code/scripts/lib/cli-external-packages.ts";
import { resolveCatalogDependencies } from "./t3code/scripts/lib/resolve-catalog.ts";

const root = import.meta.dirname;
const t3 = join(root, "t3code");
const dist = join(t3, "apps/server/dist");
const out = join(root, "release");
const cache = join(out, ".downloads");
const YAML = createRequire(join(t3, "apps/server/package.json"))("yaml");
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

const NODE = json(join(t3, "package.json")).engines.node;
const PNPM = json(join(t3, "package.json")).packageManager;
const UV = "0.13.6";
const TECTONIC = "0.17.0";
const TARGETS = {
  "mac-arm64": {
    platform: "mac", arch: "arm64", node: "darwin-arm64.tar.gz", uv: "aarch64-apple-darwin.tar.gz",
    tectonic: "aarch64-apple-darwin.tar.gz",
    tectonicSha: "a3f1cac7c5678f01661a92212f58480ae3b0634115d880dbc59e2953ded45667",
  },
  "mac-x64": {
    platform: "mac", arch: "x64", node: "darwin-x64.tar.gz", uv: "x86_64-apple-darwin.tar.gz",
    tectonic: "x86_64-apple-darwin.tar.gz",
    tectonicSha: "7c90ef5b6ddb1eb1937e4337add5237b79338e4b9676459fa91187d24d6cdf80",
  },
  "win-x64": {
    platform: "win", arch: "x64", node: "win-x64.zip", uv: "x86_64-pc-windows-msvc.zip",
    tectonic: "x86_64-pc-windows-msvc.zip",
    tectonicSha: "f61ce51f0b0ade1015b7de7ef368541c5424e9756ecbd0d7af97d6d48030845f",
  },
} as const;
type Target = keyof typeof TARGETS;

const run = (command: string, args: string[], cwd: string) =>
  new Promise<void>((done, fail) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "ignore", "inherit"], shell: process.platform === "win32" });
    child.on("error", fail);
    child.on("exit", (code) => (code === 0 ? done() : fail(new Error(`${command} ${args[0]} failed (${code}).`))));
  });

const get = async (url: string) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};

/** Downloads once, checks the SHA-256, then unpacks the archive into `into`. */
async function unpack(url: string, sha: string, into: string) {
  const file = join(cache, basename(url));
  const valid = () => createHash("sha256").update(readFileSync(file)).digest("hex") === sha;
  if (!existsSync(file) || !valid()) {
    writeFileSync(file, await get(url));
    if (!valid()) throw new Error(`The SHA-256 of ${basename(url)} does not match.`);
  }
  mkdirSync(into, { recursive: true });
  // The tar that ships with macOS and Windows also opens zips.
  await run("tar", ["-xf", file, "-C", into], into);
}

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
  await run("npx", ["--yes", PNPM, "install", "--prod", "--ignore-scripts"], into);

  const modules = join(into, "node_modules");
  const os = platform === "mac" ? "darwin" : "win32";
  const keepOnly = (dir: string, name: string) => {
    if (!existsSync(join(dir, name))) throw new Error(`${dir} has no binary for ${name}.`);
    for (const entry of readdirSync(dir)) if (entry !== name) rmSync(join(dir, entry), { recursive: true });
  };
  keepOnly(join(modules, "node-pty/prebuilds"), `${os}-${arch}`);
  keepOnly(join(modules, "onnxruntime-node/bin/napi-v6"), os);
  keepOnly(join(modules, "onnxruntime-node/bin/napi-v6", os), arch);
  const helper = join(modules, `node-pty/prebuilds/${os}-${arch}/spawn-helper`);
  if (existsSync(helper)) chmodSync(helper, 0o755);
  for (const entry of ["pnpm-workspace.yaml", "pnpm-lock.yaml", "patches", "node_modules/.pnpm", "node_modules/.modules.yaml", "node_modules/.pnpm-workspace-state-v1.json"])
    rmSync(join(into, entry), { recursive: true, force: true });
  for (const entry of readdirSync(modules, { recursive: true, withFileTypes: true }))
    if (entry.name === ".bin") rmSync(join(entry.parentPath, entry.name), { recursive: true, force: true });
}

async function pack(target: Target) {
  const spec = TARGETS[target];
  const exe = spec.platform === "win" ? ".exe" : "";
  const work = mkdtempSync(join(tmpdir(), "package-"));
  try {
    const stage = join(work, "Research-Orchestrator");
    const app = join(stage, "app");
    const tools = join(stage, "tools");
    mkdirSync(app, { recursive: true });
    mkdirSync(tools);
    cpSync(dist, join(app, "dist"), { recursive: true, filter: (path) => !path.endsWith(".map") });
    cpSync(join(root, "workflows"), join(stage, "workflows"), { recursive: true, filter: (path) => !path.endsWith(".test.ts") });
    cpSync(join(root, "start.mjs"), join(stage, "start.mjs"));
    cpSync(join(t3, "LICENSE"), join(stage, "LICENSE-T3-Code.txt"));
    const launcher = spec.platform === "win" ? "Start.bat" : "Start.command";
    cpSync(join(root, launcher), join(stage, launcher));
    cpSync(join(root, "READ-ME-FIRST.txt"), join(stage, "READ-ME-FIRST.txt"));

    const nodeName = `node-v${NODE}-${spec.node}`;
    const uvUrl = `https://github.com/astral-sh/uv/releases/download/${UV}/uv-${spec.uv}`;
    const [sums, uvSum] = await Promise.all([
      get(`https://nodejs.org/dist/v${NODE}/SHASUMS256.txt`), get(`${uvUrl}.sha256`),
    ]);
    const nodeSha = String(sums).split("\n").find((line) => line.endsWith(`  ${nodeName}`))!.split(" ")[0]!;
    const got = join(work, "downloads");
    await Promise.all([
      installExternals(app, spec),
      unpack(`https://nodejs.org/dist/v${NODE}/${nodeName}`, nodeSha, join(got, "node")),
      unpack(uvUrl, String(uvSum).trim().split(/\s/)[0]!, join(got, "uv")),
      unpack(
        `https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40${TECTONIC}/tectonic-${TECTONIC}-${spec.tectonic}`,
        spec.tectonicSha, join(got, "tectonic"),
      ),
    ]);
    const files = readdirSync(got, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    for (const name of ["node", "uv", "uvx", "tectonic"]) {
      const file = files.find((entry) => entry.name === `${name}${exe}`);
      if (!file) throw new Error(`${name}${exe} is not in its download.`);
      renameSync(join(file.parentPath, file.name), join(tools, file.name));
      chmodSync(join(tools, file.name), 0o755);
    }
    const license = files.find((entry) => entry.name === "LICENSE" && entry.parentPath.includes("node-v"))!;
    renameSync(join(license.parentPath, license.name), join(tools, "LICENSE-Node.txt"));

    const zip = join(out, `Research-Orchestrator-${target}.zip`);
    rmSync(zip, { force: true });
    if (process.platform === "win32") await run("tar", ["-a", "-cf", zip, "Research-Orchestrator"], work);
    else await run("zip", ["-q", "-r", "-y", "-X", zip, "Research-Orchestrator"], work);
    console.log(zip);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const asked = process.argv.slice(2);
const unknown = asked.filter((name) => !(name in TARGETS));
if (unknown.length > 0) throw new Error(`Unknown: ${unknown.join(", ")}. Choices: ${Object.keys(TARGETS).join(", ")}.`);
if (process.platform === "win32" && asked.some((name) => name.startsWith("mac")))
  throw new Error("Make the Mac package on a Mac: a zip made on Windows loses the files' permission to run.");
if (!existsSync(join(dist, "client/index.html"))) throw new Error("Build the app first; see README.md.");
mkdirSync(cache, { recursive: true });
const targets = (asked.length > 0 ? asked : process.platform === "win32" ? ["win-x64"] : ["mac-arm64", "win-x64"]) as Target[];
await Promise.all(targets.map(pack));
