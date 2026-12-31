// Keeps t3code/ in step with T3 Code while Research stays apart from it. Settings: upstream.json.
//   node scripts/upstream.ts check         fails when t3code/ differs from upstream outside what upstream.json allows
//   node scripts/upstream.ts update [ref]  merges a newer T3 Code (default: main) into t3code/, without committing
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Settings = {
  /** Where T3 Code comes from, and the commit t3code/ is based on. */
  readonly repository: string;
  readonly commit: string;
  /** Upstream paths left out here. An update never brings them back. */
  readonly dropped: ReadonlyArray<string>;
  /** Files a command writes. An update takes upstream's, and the command adds what Research needs. */
  readonly generated: ReadonlyArray<string>;
  /** Upstream files Research has to change. Everything else of Research is a file of its own. */
  readonly edited: ReadonlyArray<string>;
};

export const covers = (paths: ReadonlyArray<string>, file: string) =>
  paths.some((path) => file === path || (path.endsWith("/") && file.startsWith(path)));

/** Upstream files that differ here although nothing in the settings allows it. */
export const strayEdits = (
  settings: Pick<Settings, "dropped" | "generated" | "edited">,
  upstream: ReadonlyMap<string, string>,
  ours: ReadonlyMap<string, string>,
) =>
  [...upstream]
    .filter(([file, blob]) => {
      if (covers(settings.dropped, file)) return ours.has(file);
      return ours.get(file) !== blob && !covers([...settings.generated, ...settings.edited], file);
    })
    .map(([file]) => file);

const root = join(import.meta.dirname, "..");
const settingsFile = join(import.meta.dirname, "upstream.json");
const cache = join(root, ".upstream-t3code.git");
const git = (args: ReadonlyArray<string>, options: { env?: object; input?: string; fails?: boolean } = {}) => {
  try {
    return execFileSync("git", ["-c", "core.longpaths=true", ...args], {
      cwd: root, encoding: "utf8", maxBuffer: 2 ** 30, input: options.input,
      stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...options.env },
    }).trim();
  } catch (error) {
    // `merge-tree` exits with 1 when there are conflicts, which its output lists.
    if (options.fails && (error as { status?: number }).status === 1) return String((error as { stdout?: string }).stdout).trim();
    throw error;
  }
};

const filesOf = (listing: string) =>
  new Map(
    listing.split("\0").filter(Boolean).map((line) => {
      const [info = "", file = ""] = line.split("\t");
      return [file, info.split(" ").find((part) => /^[0-9a-f]{40}$/.test(part)) ?? ""] as const;
    }),
  );

function openCache(repository: string) {
  if (!existsSync(cache)) git(["init", "--quiet", "--bare", cache]);
  const objects = git(["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
  const env = { GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects.replaceAll("\\", "/")) };
  const inCache = (args: ReadonlyArray<string>, options: Parameters<typeof git>[1] = {}) =>
    git([`--git-dir=${cache}`, ...args], { ...options, env: { ...env, ...options.env } });
  const has = (commit: string) => {
    try {
      execFileSync("git", [`--git-dir=${cache}`, "cat-file", "-e", `${commit}^{tree}`], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  };
  const fetch = (ref: string) => {
    if (/^[0-9a-f]{40}$/.test(ref) && has(ref)) return ref;
    inCache(["fetch", "--quiet", "--no-tags", "--depth", "1", repository, ref]);
    return inCache(["rev-parse", "FETCH_HEAD"]);
  };
  return { inCache, fetch };
}

const readSettings = () => JSON.parse(readFileSync(settingsFile, "utf8")) as Settings;

/** Every file by its content: of the T3 Code version t3code/ is based on, and of t3code/ as Git has it. */
function bothSides(settings: Settings) {
  const { inCache, fetch } = openCache(settings.repository);
  const upstream = filesOf(inCache(["ls-tree", "-r", "-z", fetch(settings.commit)]));
  const ours = filesOf(git(["ls-files", "-s", "-z", "--", "t3code"]).replaceAll("\tt3code/", "\t"));
  return { upstream, ours };
}

/** Whether a file of t3code/ is T3 Code's own, unchanged, so that its project has already tested it. */
export function unchangedFromUpstream(): (file: string) => boolean {
  const { upstream, ours } = bothSides(readSettings());
  return (file) => ours.has(file) && ours.get(file) === upstream.get(file);
}

/** A file as the T3 Code version t3code/ is based on has it. */
export function upstreamText(file: string): string {
  const settings = readSettings();
  const { inCache, fetch } = openCache(settings.repository);
  return inCache(["show", `${fetch(settings.commit)}:${file}`]);
}

function check(settings: Settings) {
  const { upstream, ours } = bothSides(settings);
  const stray = strayEdits(settings, upstream, ours);
  if (stray.length === 0) {
    console.log(`t3code/ is T3 Code ${settings.commit.slice(0, 8)} plus Research and ${settings.edited.length} edited files.`);
    return;
  }
  console.error(
    `${stray.length} upstream files differ from T3 Code ${settings.commit.slice(0, 8)}:\n  ${stray.slice(0, 40).join("\n  ")}\n` +
      "Move the change to a file of Research's own. Where Research must hook in, add the file to `edited` in scripts/upstream.json.",
  );
  process.exitCode = 1;
}

function update(settings: Settings, ref: string) {
  // `pnpm install` rewrites the lockfile each time, and an update takes upstream's version of it anyway.
  const changes = git(["status", "--porcelain", "-z", "--", "t3code"]).split("\0").map((line) => line.replace(/^.*?t3code\//, ""));
  if (changes.some((file) => file !== "" && !covers(settings.generated, file))) {
    throw new Error("t3code/ has changes that are not committed. Commit them first, so the update can be undone.");
  }
  const { inCache, fetch } = openCache(settings.repository);
  const base = fetch(settings.commit);
  const next = fetch(ref);
  if (next === settings.commit) return console.log(`Already at T3 Code ${next.slice(0, 8)}.`);
  const scratch = mkdtempSync(join(tmpdir(), "t3-upstream-"));
  try {
    const index = { GIT_INDEX_FILE: join(scratch, "index") };
    const baseTree = `${base}^{tree}`;
    /** A tree without the dropped paths, with the generated files as `generated` has them. */
    const plain = (tree: string, generated: string) => {
      inCache(["read-tree", tree], { env: index });
      const known = filesOf(inCache(["ls-files", "-s", "-z"], { env: index }));
      const wanted = inCache(["ls-tree", "-r", "-z", generated]).split("\0")
        .filter((line) => covers(settings.generated, line.split("\t")[1] ?? ""));
      const removed = [...known.keys()].filter((file) => covers([...settings.dropped, ...settings.generated], file));
      const lines = [...removed.map((file) => `0 ${"0".repeat(40)}\t${file}`),
        ...wanted.map((line) => line.replace(" blob ", " "))];
      inCache(["update-index", "-z", "--index-info"], { env: index, input: lines.map((line) => `${line}\0`).join("") });
      return inCache(["write-tree"], { env: index });
    };
    const who = { GIT_AUTHOR_NAME: "upstream", GIT_AUTHOR_EMAIL: "upstream@localhost", GIT_COMMITTER_NAME: "upstream", GIT_COMMITTER_EMAIL: "upstream@localhost" };
    const commit = (tree: string, ...parents: ReadonlyArray<string>) =>
      inCache(["commit-tree", tree, "-m", "update", ...parents.flatMap((parent) => ["-p", parent])], { env: who });
    const ours = git(["rev-parse", "HEAD:t3code"]);
    const from = commit(plain(baseTree, `${next}^{tree}`));
    const [merged = "", ...conflicts] = inCache(
      ["merge-tree", "--write-tree", "--name-only", "--no-messages", commit(plain(ours, `${next}^{tree}`), from), commit(plain(`${next}^{tree}`, `${next}^{tree}`), from)],
      { fails: true },
    ).split("\n");

    const target = join(root, "t3code");
    const after = filesOf(inCache(["ls-tree", "-r", "-z", merged]));
    const before = filesOf(inCache(["ls-tree", "-r", "-z", ours]));
    for (const file of before.keys()) if (!after.has(file)) rmSync(join(target, file), { force: true });
    const changed = [...after].filter(([file, blob]) => before.get(file) !== blob).map(([file]) => file);
    mkdirSync(target, { recursive: true });
    inCache(["read-tree", merged], { env: index });
    inCache([`--work-tree=${target}`, "checkout-index", "-f", "-q", "-z", "--stdin"], { env: index, input: changed.map((file) => `${file}\0`).join("") });
    writeFileSync(settingsFile, `${JSON.stringify({ ...settings, commit: next }, null, 2)}\n`);

    console.log(`t3code/ now has T3 Code ${next.slice(0, 8)}: ${changed.length} files changed.`);
    if (conflicts.length > 0) console.log(`Resolve the conflict markers in:\n  ${conflicts.map((file) => `t3code/${file}`).join("\n  ")}`);
    console.log(
      "Then, in t3code: `pnpm install --ignore-scripts`, `pnpm --filter @t3tools/web run i18n:generate`, and `pnpm exec vp fmt apps/web/src/i18n/translations`.\n" +
        "At the root: `node scripts/upstream.ts check` and the tests in README.md.",
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const settings = readSettings();
  const [command, ref = "main"] = process.argv.slice(2);
  if (command === "check") check(settings);
  else if (command === "update") update(settings, ref);
  else {
    console.error("Usage: node scripts/upstream.ts check | update [ref]");
    process.exitCode = 1;
  }
}
