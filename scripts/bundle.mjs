// Renews bundled/, the programs that come with this repo so that nothing has to be installed first:
//   node scripts/bundle.mjs
// Takes the Node version that T3 Code asks for, and the versions of uv and Tectonic in tools.mjs.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TARGETS, fetchTool, pack, versions } from "./tools.mjs";

const root = join(import.meta.dirname, "..");
const node = JSON.parse(readFileSync(join(root, "t3code/package.json"), "utf8")).engines.node;
const bundled = join(root, "bundled");
rmSync(bundled, { recursive: true, force: true });
await Promise.all(
  Object.keys(TARGETS).flatMap((target) =>
    ["node", "uv", "tectonic"].map(async (name) => {
      const work = mkdtempSync(join(tmpdir(), "bundle-"));
      try {
        await fetchTool(name, target, join(work, "files"), { version: node });
        mkdirSync(join(bundled, target), { recursive: true });
        const file = join(bundled, target, `${name}${target.startsWith("win") ? ".zip" : ".tar.gz"}`);
        pack(join(work, "files"), file);
        const size = statSync(file).size;
        console.log(`${target} ${name}: ${(size / 2 ** 20).toFixed(1)} MB`);
        if (size > 95 * 2 ** 20) throw new Error("GitHub refuses files over 100 MB.");
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    }),
  ),
);
// The launchers unpack again when this differs from what they unpacked last.
writeFileSync(join(bundled, "version.txt"), `node ${node}\nuv ${versions.uv}\ntectonic ${versions.tectonic}\n`);
