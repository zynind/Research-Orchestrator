// The programs the app needs besides itself, each a fixed version whose SHA-256 is checked.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const PNPM = { version: "12.26.0", integrity: "sha512-W05eCOcD3LyL/gkedH0c9ws0Sdlto5E3sFDLSQTz6qTOPPnkX7CaMpCmTwPY6LNw+VuQ75qTf9APs5+DNINFqQ==" };
const UV = "0.13.6";
const TECTONIC = "0.17.0";
export const versions = { uv: UV, tectonic: TECTONIC };
/** Every system there is a package for, and what the makers of the tools call it. */
export const TARGETS = {
  "mac-arm64": {
    platform: "mac", arch: "arm64", node: "darwin-arm64.tar.gz", other: "aarch64-apple-darwin.tar.gz",
    tectonicSha: "a3f1cac7c5678f01661a92212f58480ae3b0634115d880dbc59e2953ded45667",
  },
  "mac-x64": {
    platform: "mac", arch: "x64", node: "darwin-x64.tar.gz", other: "x86_64-apple-darwin.tar.gz",
    tectonicSha: "7c90ef5b6ddb1eb1937e4337add5237b79338e4b9676459fa91187d24d6cdf80",
  },
  "win-x64": {
    platform: "win", arch: "x64", node: "win-x64.zip", other: "x86_64-pc-windows-msvc.zip",
    tectonicSha: "f61ce51f0b0ade1015b7de7ef368541c5424e9756ecbd0d7af97d6d48030845f",
  },
  "linux-x64": {
    platform: "linux", arch: "x64", node: "linux-x64.tar.gz", other: "x86_64-unknown-linux-musl.tar.gz",
    tectonicSha: "8533d07f9ccbd7a65824b9e0459041bca34af1eb33daba48f59215593753a3b7",
  },
};

const get = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};
const tar = (args) => {
  // The tar that ships with macOS and Windows also knows zips. Git for Windows has one that does not.
  const command = process.platform === "win32" ? join(process.env.SystemRoot, "System32/tar.exe") : "tar";
  const { status, stderr } = spawnSync(command, args, { encoding: "utf8" });
  if (status !== 0) throw new Error(`tar ${args.join(" ")} failed. ${stderr}`);
};
export const unpack = (file, into) => {
  mkdirSync(into, { recursive: true });
  // The tar of Linux knows no zips.
  if (process.platform === "linux" && file.endsWith(".zip")) {
    const { status, stderr } = spawnSync("unzip", ["-q", file, "-d", into], { encoding: "utf8" });
    if (status !== 0) throw new Error(`unzip ${file} failed. ${stderr}`);
  } else tar(["-xf", file, "-C", into]);
};
export const pack = (from, file) => tar(["-a", "-cf", file, "-C", from, ...readdirSync(from)]);

const sources = {
  node: async ({ node }, version) => {
    const base = `https://nodejs.org/dist/v${version}`;
    const name = `node-v${version}-${node}`;
    const sums = String(await get(`${base}/SHASUMS256.txt`));
    return { url: `${base}/${name}`, sha: sums.split("\n").find((line) => line.endsWith(`  ${name}`)).split(" ")[0], files: ["node"] };
  },
  uv: async ({ other }) => {
    const url = `https://github.com/astral-sh/uv/releases/download/${UV}/uv-${other}`;
    return { url, sha: String(await get(`${url}.sha256`)).trim().split(/\s/)[0], files: ["uv", "uvx"] };
  },
  tectonic: async ({ other, tectonicSha }) => ({
    url: `https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40${TECTONIC}/tectonic-${TECTONIC}-${other}`,
    sha: tectonicSha, files: ["tectonic"],
  }),
};

/** Downloads a tool for `target` into the folder `into`. */
export async function fetchTool(name, target, into, { version } = {}) {
  const spec = TARGETS[target];
  const { url, sha, files } = await sources[name](spec, version);
  mkdirSync(into, { recursive: true });
  const work = mkdtempSync(join(into, ".download-"));
  try {
    const file = join(work, basename(url));
    const data = await get(url);
    if (createHash("sha256").update(data).digest("hex") !== sha) throw new Error(`The SHA-256 of ${basename(url)} does not match.`);
    writeFileSync(file, data);
    unpack(file, join(work, "files"));
    const found = readdirSync(join(work, "files"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    const take = (from, to) => {
      const entry = found.find(({ name }) => name === from);
      if (!entry) throw new Error(`${from} is not in ${basename(url)}.`);
      renameSync(join(entry.parentPath, entry.name), join(into, to));
      return join(into, to);
    };
    for (const each of files) {
      const program = `${each}${spec.platform === "win" ? ".exe" : ""}`;
      chmodSync(take(program, program), 0o755);
    }
    if (name === "node") take("LICENSE", "LICENSE-Node.txt");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Puts pnpm into `into` and returns the script Node runs it with. */
export async function fetchPnpm(into) {
  const script = join(into, `pnpm-${PNPM.version}/package/bin/pnpm.mjs`);
  if (existsSync(script)) return script;
  mkdirSync(into, { recursive: true });
  const data = await get(`https://registry.npmjs.org/pnpm/-/pnpm-${PNPM.version}.tgz`);
  if (`sha512-${createHash("sha512").update(data).digest("base64")}` !== PNPM.integrity) throw new Error("The download of pnpm does not match.");
  const file = join(into, "pnpm.tgz");
  writeFileSync(file, data);
  unpack(file, join(into, `pnpm-${PNPM.version}`));
  rmSync(file);
  return script;
}
