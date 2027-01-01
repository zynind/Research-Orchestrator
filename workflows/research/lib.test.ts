import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import * as lib from "./lib.ts";

const local = { kind: "local" } as const;
const project = () => {
  const dir = mkdtempSync(join(tmpdir(), "research-"));
  mkdirSync(join(dir, ".research", "runs"), { recursive: true });
  return dir;
};
const finish = async (dir: string, compute: lib.Compute, id: string) => {
  for (let look = 0; look < 60; look++) {
    const state = await lib.poll(dir, compute, id);
    if (state.status !== "running") return state;
    await sleep(500);
  }
  throw new Error("The experiment did not end.");
};
const script = `const fs = require("node:fs");
const dir = process.env.RESEARCH_RUN_DIR;
fs.appendFileSync(dir + "/starts", "x");
if (process.argv[2] === "fail") throw new Error("broken split");
if (process.argv[2] !== "silent") fs.writeFileSync(dir + "/metrics.json", '{"f1":{"mean":0.8123}}');`;

const bash = "C:/Program Files/Git/bin/bash.exe";
// Without a server, "bash -c <script>" stands in for "ssh host <script>".
const computes: ReadonlyArray<[string, (dir: string) => lib.Compute]> = [
  ["local", () => local],
  [
    "ssh",
    () => ({
      kind: "ssh",
      command: [existsSync(bash) ? bash : "bash", "-c"],
      dir: mkdtempSync(join(tmpdir(), "remote-")).replaceAll("\\", "/"),
    }),
  ],
];
for (const [name, make] of computes) {
  test(`${name}: an experiment succeeds only with its metrics`, { concurrency: true }, async () => {
    const dir = project();
    const compute = make(dir);
    writeFileSync(join(dir, "job.cjs"), script);
    const start = (id: string, mode: string) =>
      lib.launch(dir, compute, { id, command: `node job.cjs ${mode}`, maxHours: 0.01 }, 1);
    await start("ok", "ok");
    assert.equal((await finish(dir, compute, "ok")).status, "succeeded");
    await start("ok", "ok");
    await sleep(500);
    assert.equal((await finish(dir, compute, "ok")).status, "succeeded");
    assert.equal(readFileSync(join(dir, ".research/runs/ok/starts"), "utf8"), "x", "started once");
    await start("bad", "fail");
    const bad = await finish(dir, compute, "bad");
    assert.equal(bad.status, "failed");
    assert.match(bad.detail, /broken split/);
    await start("silent", "silent");
    assert.match((await finish(dir, compute, "silent")).detail, /metrics\.json/);
  });
}

for (const [name, make] of computes) {
  test(`${name}: an attempt that only seemed lost does not end the one that took its place`, { concurrency: true }, async () => {
    const dir = project();
    const compute = make(dir);
    const run = (seconds: number) => ({
      id: "twice",
      command: `node -e "setTimeout(() => require('node:fs').writeFileSync(process.env.RESEARCH_RUN_DIR + '/metrics.json', '{}'), ${seconds * 1000})"`,
      maxHours: 0.02,
    });
    await lib.launch(dir, compute, run(60), 1);
    await sleep(1_500);
    await lib.launch(dir, compute, run(8), 2);
    assert.equal((await finish(dir, compute, "twice")).status, "succeeded");
  });
}

test("a link that leads nowhere does not stop a study", async () => {
  const dir = project();
  writeFileSync(join(dir, "plan.md"), "# Plan");
  try {
    symlinkSync(join(dir, "gone"), join(dir, "latest"));
  } catch {
    return; // Windows allows links only to some accounts.
  }
  await lib.intake(dir, local);
});

test("paths as Windows writes them are understood, and ones that leave the folder are not", () => {
  const dir = project();
  mkdirSync(join(dir, ".research/runs/a"), { recursive: true });
  writeFileSync(join(dir, ".research/runs/a/metrics.json"), "{}");
  const kept = (file: string) => lib.feasible(dir, [{ files: [file] }], 4).accepted.length;
  assert.deepEqual([".research\\runs\\a\\metrics.json", ".research\\runs\\..\\..\\secret"].map(kept), [1, 0]);
});

test("what a run wrote before it failed is no result", () => {
  const dir = project();
  mkdirSync(join(dir, ".research/runs/cut"), { recursive: true });
  writeFileSync(join(dir, ".research/runs/cut/metrics.json"), '{"f1":0.9}');
  for (let look = 0; look < 2; look++) assert.equal(lib.outcome(dir, "cut", 1).status, "failed");
  assert.ok(!existsSync(join(dir, ".research/runs/cut/metrics.json")));
  assert.ok(existsSync(join(dir, ".research/runs/cut/metrics.failed.json")));
});

test("local: a run past its time limit is stopped", async () => {
  const dir = project();
  await lib.launch(
    dir,
    local,
    { id: "slow", command: 'node -e "setTimeout(() => {}, 60000)"', maxHours: 2 / 3600 },
    1,
  );
  assert.match((await finish(dir, local, "slow")).detail, /time limit/);
});

test("local: a run whose process vanished is lost", async () => {
  const dir = project();
  mkdirSync(join(dir, ".research/runs/gone"));
  writeFileSync(
    join(dir, ".research/runs/gone/status.json"),
    JSON.stringify({ attempt: 1, status: "running", heartbeat: Date.now() - 600_000 }),
  );
  assert.equal((await lib.poll(dir, local, "gone")).status, "lost");
});

test("claims must match their result files", () => {
  const dir = project();
  mkdirSync(join(dir, ".research/analysis"));
  writeFileSync(join(dir, ".research/analysis/results.json"), '{"f1":{"mean":0.8123}}');
  const claim = { macro: "FOne", value: 81.23, digits: 2, scale: 100, source: ".research/analysis/results.json", path: "f1.mean" };
  const write = (claims: unknown) =>
    writeFileSync(join(dir, ".research/analysis/claims.json"), JSON.stringify(claims));
  write([{ ...claim, value: 85 }]);
  assert.match(lib.checkClaims(dir)[0]!, /claims 85/);
  write([{ ...claim, path: "f1.max" }]);
  assert.match(lib.checkClaims(dir)[0]!, /no number/);
  write([{ ...claim, source: "notes.json" }]);
  assert.match(lib.checkClaims(dir)[0]!, /source must be/);
  write([claim]);
  assert.deepEqual(lib.checkClaims(dir), []);
  assert.match(
    readFileSync(join(dir, "paper/numbers.tex"), "utf8"),
    /\\newcommand\{\\resFOne\}\{\\ensuremath\{81\.23\}\\xspace\}/,
  );
});

test("shared memory replaces an entry written twice", () => {
  const dir = project();
  const entry = { key: "a", stage: "Plan", summary: "First", decisions: ["Use F1"], next: "Code" };
  lib.remember(dir, entry);
  lib.remember(dir, { ...entry, summary: "Second" });
  const state = readFileSync(join(dir, ".research/STATE.md"), "utf8");
  assert.ok(state.includes("Second") && !state.includes("First"));
  assert.equal(state.match(/Use F1/g)!.length, 1);
});

test("shared memory holds the latest version of each work and its last review", () => {
  const dir = project();
  for (const key of ["design", "design/review/1", "design/fix/1", "design/review/2", "design/revise/1", "implement/data"])
    lib.remember(dir, { key, stage: key, summary: `Summary of ${key}.`, decisions: [], next: "" });
  const state = readFileSync(join(dir, ".research/STATE.md"), "utf8");
  assert.deepEqual(state.match(/(?<=Summary of ).+(?=\.)/g), ["design/review/2", "design/revise/1", "implement/data"]);
});

test("what the person asks reaches the plan and the shared memory", async () => {
  const dir = project();
  mkdirSync(join(dir, ".research"), { recursive: true });
  writeFileSync(join(dir, ".research/instructions.md"), "- Study memes only.\n");
  const { documents } = await lib.intake(dir);
  assert.ok(documents.includes(join(".research", "instructions.md")));
  lib.remember(dir, { key: "a", stage: "Plan", summary: "S", decisions: [], next: "Code" });
  assert.match(
    readFileSync(join(dir, ".research/STATE.md"), "utf8"),
    /## Instructions from the person\n\n- Study memes only\.\n\n## Next/,
  );
});

test("citations are checked against Crossref and arXiv", async () => {
  const dir = project();
  mkdirSync(join(dir, "paper"));
  writeFileSync(join(dir, "paper/main.tex"), "\\citep{bert,wrong} \\cite[p.~1]{absent} % \\cite{old}");
  writeFileSync(
    join(dir, "paper/refs.bib"),
    `@inproceedings{bert, title = {{BERT}: Pre-training of Deep Bidirectional Transformers for Language Understanding}, doi = {10.18653/v1/N19-1423}}
@article{wrong, title={An Invented Study of Memes}, eprint={1706.03762}}`,
  );
  const { problems, unchecked } = await lib.checkCitations(dir);
  assert.deepEqual(unchecked, []);
  assert.equal(problems.length, 2);
  assert.match(problems.join("\n"), /absent: cited but absent[\s\S]*wrong: its identifier belongs to "Attention/);
});

test("titles in any script are compared, and a style is no citation", async () => {
  assert.ok(lib.sameTitle("\u57fa\u4e8e\u6df1\u5ea6\u5b66\u4e60\u7684\u7814\u7a76", "\u57fa\u4e8e\u6df1\u5ea6\u5b66\u4e60\u7684\u7814\u7a76"));
  assert.ok(!lib.sameTitle("\u57fa\u4e8e\u6df1\u5ea6", "\u041c\u043e\u0434\u0435\u043b\u044c"));
  assert.ok(lib.sameTitle("\u00c9tude sur la d\u00e9tection", "Etude sur la detection"));
  const dir = project();
  mkdirSync(join(dir, "paper"));
  writeFileSync(join(dir, "paper/main.tex"), "\\citestyle{acmauthoryear}\\nocite{*}");
  writeFileSync(join(dir, "paper/refs.bib"), "");
  assert.deepEqual((await lib.checkCitations(dir)).problems, ["The paper cites nothing."]);
});

test("a retracted paper is reported, and a missing DOI is found by its exact title", async () => {
  const dir = project();
  mkdirSync(join(dir, "paper"));
  writeFileSync(join(dir, "paper/main.tex"), "\\cite{mmr,momenta,invented}");
  writeFileSync(
    join(dir, "paper/refs.bib"),
    `@article{mmr, title={Ileal-lymphoid-nodular hyperplasia, non-specific colitis, and pervasive developmental disorder in children}, doi={10.1016/S0140-6736(97)11096-0}}
@inproceedings{momenta, title={{MOMENTA}: A Multimodal Framework for Detecting Harmful Memes and Their Targets}}
@article{invented, title={A Completely Invented Study of Indonesian Meme Topics With Transformers}}`,
  );
  const { problems, unchecked } = await lib.checkCitations(dir);
  assert.equal(problems.length, 2, problems.join("\n"));
  assert.match(problems[0]!, /mmr: was retracted \(https:\/\/doi\.org\/10\.1016/);
  assert.match(problems[1]!, /momenta: has no DOI\. Add doi = \{10\.18653\/v1\/2021\.findings-emnlp\.379\}/);
  assert.match(unchecked.join(), /^invented: has neither/);
});

test("every figure names its script and the results it shows", () => {
  const dir = project();
  assert.deepEqual(lib.checkFigures(dir), [], "a study without figures has nothing to name");
  for (const folder of ["paper/figures", ".research/analysis", "analysis"]) mkdirSync(join(dir, folder), { recursive: true });
  for (const file of ["paper/figures/f1.pdf", "analysis/plot.py", ".research/analysis/results.json"]) writeFileSync(join(dir, file), "{}");
  const write = (entry: object) =>
    writeFileSync(join(dir, ".research/analysis/figures.json"), JSON.stringify([{ file: "paper/figures/f1.pdf", ...entry }]));
  assert.match(lib.checkFigures(dir)[0]!, /figures\.json is missing/);
  write({ script: "analysis/gone.py", sources: [".research/analysis/results.json"] });
  assert.match(lib.checkFigures(dir)[0]!, /script analysis\/gone\.py does not exist/);
  write({ script: "analysis/plot.py", sources: [] });
  assert.match(lib.checkFigures(dir)[0]!, /names no result files/);
  write({ script: "analysis/plot.py", sources: ["analysis/plot.py", ".research/runs/../../secret"] });
  assert.equal(lib.checkFigures(dir).length, 2);
  write({ script: "analysis/plot.py", sources: [".research/analysis/results.json"] });
  assert.deepEqual(lib.checkFigures(dir), []);
  write({ script: "analysis/plot.py", diagram: true });
  assert.deepEqual(lib.checkFigures(dir), []);
});

test("the source of the paper is searched for what a reviewer should judge", () => {
  const dir = project();
  mkdirSync(join(dir, "paper/figures"), { recursive: true });
  writeFileSync(join(dir, "paper/figures/unused.pdf"), "");
  writeFileSync(join(dir, "paper/numbers.tex"), "\\newcommand{\\resF}{0.81}");
  writeFileSync(join(dir, "paper/refs.bib"), "@misc{used, title={U}}\n@misc{idle, title={I}}");
  writeFileSync(
    join(dir, "paper/main.tex"),
    [
      "\\includegraphics[width=0.8\\linewidth]{figures/f1.pdf}\\label{fig:one}",
      "We reach \\resF{} macro-F1 \\citep[Table 1.2]{used}. % was 0.79",
      "The baseline reaches 0.79, or 12.5\\% less.",
      "Surprisingly, it fails.",
      "\\label{tab:main} See Table~\\ref{tab:main}.",
    ].join("\n"),
  );
  assert.deepEqual(lib.lintPaper(dir), [
    "main.tex:3: typed by hand, a result must use its \\res macro: 0.79, 12.5\\%",
    "main.tex:4: calls a finding surprising without a source for what was expected",
    "fig:one: never mentioned in the text",
    "figures/unused.pdf: made but not in the paper",
    "idle: in refs.bib but never cited",
  ]);
});

test("a part that is included with ./ is read too", () => {
  const dir = project();
  mkdirSync(join(dir, "paper/sections"), { recursive: true });
  writeFileSync(join(dir, "paper/main.tex"), "\\begin{document}\\input{./sections/method}\\end{document}");
  writeFileSync(join(dir, "paper/sections/method.tex"), "We run train.py.");
  assert.match(lib.codeInPaper(dir).join("\n"), /train\.py/);
});

test("names from the code stay out of the paper, but for one table in the appendix", () => {
  const dir = project();
  mkdirSync(join(dir, "paper"), { recursive: true });
  const write = (main: string, appendix = "") =>
    writeFileSync(join(dir, "paper/main.tex"), "\\documentclass{article}\\newcommand{\\x}{\\texttt{a}}\\begin{document}" + main + "\\appendix " + appendix + "\\end{document}");
  const table = "\\begin{table}\\texttt{torch==2.1} \\texttt{indobenchmark/indobert}\\end{table}";
  write(
    "We train IndoBERT \\citep{some_key} with scikit-learn on 1,600 headlines from Kompas.com for head/medium/tail, image/text-based, and CPU/GPU runs \\label{tab:a_b} \\url{https://x.org/data_a.csv} and $x_{\\mathrm{a\\_b}}$.",
    table,
  );
  assert.deepEqual(lib.codeInPaper(dir), []);
  write(
    "From raw\\_click\\_id\\_csv.zip, the \\texttt{sub\\_category} with \\texttt{sublinear\\_tf=True}, \\verb|topic_oof|, pos\\_weight, aiatums/INDOMEME, indolem/indobertweet-base-uncased, PyTorch 2.14.1+cu130, and ec9aefd5bd3418b8.",
    "We ran \\texttt{uv}. " + table + table,
  );
  assert.deepEqual(lib.codeInPaper(dir), [
    "main text: say what these mean instead of their name in the code: sub_category, sublinear_tf=True, \\verb|topic_oof|, raw_click_id_csv.zip, pos_weight, 2.14.1+cu130, aiatums/INDOMEME, indolem/indobertweet-base-uncased, ec9aefd5bd3418b8",
    "appendix, outside its table for reproduction: uv",
    "appendix: 2 tables hold names from the code. Only the one for reproduction may",
  ]);
});

test("a paper that reads like a log is noticed, and its argument is listed", () => {
  const dir = project();
  mkdirSync(join(dir, "paper"), { recursive: true });
  writeFileSync(join(dir, "paper/results.tex"), "\\section{Results}\nTopics add little. The gain is small.\n\nIt is worth noting that Condition~B wins.");
  writeFileSync(
    join(dir, "paper/main.tex"),
    `\\documentclass{article}\\begin{document}\\begin{abstract}Do topics help? \\resA, \\resB, \\resC, \\resD, 12.\\end{abstract}
\\input{results}
\\begin{figure}Not a paragraph at all.\\end{figure}
\\appendix
H1 belongs here.\\end{document}`,
  );
  assert.deepEqual(lib.lintPaper(dir), [
    "abstract: 5 numbers; name only those that carry the answer",
    "main text: labels of the plan or the code instead of what they mean: Condition~B",
    "main text: words that say nothing: It is worth noting",
  ]);
  assert.deepEqual(lib.paperOutline(dir), [
    "\n# Abstract",
    "- Do topics help?",
    "\n# Results",
    "- Topics add little.",
    "- It is worth noting that Condition~B wins.",
  ]);
});

test("the paper compiles, and an undefined citation is reported", async () => {
  const dir = project();
  mkdirSync(join(dir, "paper"));
  const write = (body: string) =>
    writeFileSync(
      join(dir, "paper/main.tex"),
      `\\documentclass{article}\\begin{document}${body}\\end{document}`,
    );
  write("Hello.");
  assert.ok((await lib.compilePaper(dir)).pdf);
  write("Hello \\cite{nobody}.");
  assert.equal((await lib.compilePaper(dir)).pdf, null);
  write("See Figure \\ref{fig:confusion-matrix-of-the-best-model-on-the-test-set-of-the-study}.");
  assert.match((await lib.compilePaper(dir)).log, /Reference .*study' .*undefined/, "a line that TeX broke");
  write("A letter the font lacks: \u4f60.");
  assert.match((await lib.compilePaper(dir)).log, /Missing character: There is no \u4f60/);
});

for (const [name, make] of computes) {
  test(`${name}: experiments stop when the research is cancelled`, { concurrency: true }, async () => {
    const dir = project();
    const compute = make(dir);
    writeFileSync(join(dir, "slow.cjs"), 'setInterval(() => require("node:fs").writeFileSync(process.env.RESEARCH_RUN_DIR + "/tick", String(Date.now())), 200);');
    await lib.launch(dir, compute, { id: "slow", command: "node slow.cjs", maxHours: 1 }, 1);
    await sleep(3_000);
    assert.equal((await lib.poll(dir, compute, "slow")).status, "running");
    await lib.stopAll(dir, compute);
    assert.equal((await finish(dir, compute, "slow")).status, "failed");
  });
}

test("a new research in the same folder does not see the results of the last", async () => {
  const dir = project();
  writeFileSync(join(dir, "plan.md"), "# Plan");
  writeFileSync(join(dir, ".research/instructions.md"), "- Keep me");
  mkdirSync(join(dir, "paper"));
  writeFileSync(join(dir, "paper/main.tex"), "template");
  await lib.intake(dir);
  assert.ok(existsSync(join(dir, "paper/main.tex")), "a template of the person stays");
  // A study that stopped before its paper was written left these in the template's folder.
  mkdirSync(join(dir, "paper/figures"));
  mkdirSync(join(dir, ".research/analysis"), { recursive: true });
  for (const name of ["numbers.tex", "figures/old.png", "figures/logo.png"]) writeFileSync(join(dir, "paper", name), "x");
  writeFileSync(join(dir, ".research/analysis/figures.json"), '[{"file":"paper/figures/old.png"}]');
  lib.remember(dir, { key: "final-analysis", stage: "Analysis", summary: "", decisions: [], next: "" });
  await lib.intake(dir);
  assert.deepEqual(["main.tex", "figures/logo.png", "numbers.tex", "figures/old.png"].map((name) => existsSync(join(dir, "paper", name))), [true, true, false, false]);
  mkdirSync(join(dir, ".research/runs/main"));
  writeFileSync(join(dir, ".research/runs/main/metrics.json"), "{}");
  lib.remember(dir, { key: "paper", stage: "Paper", summary: "", decisions: ["old"], next: "" });
  const { documents } = await lib.intake(dir);
  assert.ok(!existsSync(join(dir, ".research/runs/main")) && !existsSync(join(dir, ".research/STATE.md")));
  assert.ok(!existsSync(join(dir, "paper")));
  assert.equal(lib.instructions(dir), "- Keep me");
  assert.deepEqual(documents.map((file) => file.replaceAll("\\", "/")), [".research/instructions.md", "plan.md"]);
});

test("metrics that were edited after their run are reported", () => {
  const dir = project();
  mkdirSync(join(dir, ".research/runs/a"));
  const file = join(dir, ".research/runs/a/metrics.json");
  writeFileSync(file, '{"acc":0.5}');
  const { metrics } = lib.outcome(dir, "a", 0);
  assert.doesNotMatch(lib.checkClaims(dir, { a: metrics! }).join(), /not what the run wrote/);
  writeFileSync(file, '{"acc":0.9}');
  assert.match(lib.checkClaims(dir, { a: metrics! })[0]!, /runs\/a\/metrics\.json is not what the run wrote/);
});

test("each run remembers the code it used", () => {
  const dir = project();
  const run = (id: string, attempt: number, fresh = false) => {
    lib.prepare(dir, id, attempt, fresh);
    writeFileSync(join(dir, ".research/runs", id, "metrics.json"), "{}");
  };
  mkdirSync(join(dir, "analysis"));
  writeFileSync(join(dir, "train.py"), "one");
  run("a", 1);
  writeFileSync(join(dir, "analysis/plot.py"), "reads results only");
  writeFileSync(join(dir, "data.csv"), "1,2");
  const first = lib.codeState(dir);
  assert.deepEqual(first.runs, [{ id: "a", version: first.version }]);
  writeFileSync(join(dir, "train.py"), "two");
  run("b", 1);
  const second = lib.codeState(dir);
  assert.notEqual(second.version, first.version);
  assert.deepEqual(second.runs, [{ id: "a", version: first.version }, { id: "b", version: second.version }]);
  assert.equal(readFileSync(join(dir, ".research/code", first.version, "train.py"), "utf8"), "one");
  const checkpoint = join(dir, ".research/runs/a/checkpoints/last");
  mkdirSync(join(checkpoint, ".."));
  writeFileSync(checkpoint, "");
  lib.prepare(dir, "a", 2);
  assert.ok(existsSync(checkpoint), "an ordinary retry continues");
  lib.prepare(dir, "a", 3, true);
  assert.ok(!existsSync(checkpoint), "a fresh one starts over");
  assert.ok(!existsSync(join(dir, ".research/runs/a/metrics.json")));
});

test("ssh: two studies on one machine do not see each other's results", async () => {
  const [, make] = computes[1]!;
  const compute = make("") as Extract<lib.Compute, { kind: "ssh" }>;
  const outcomes: string[] = [];
  for (const mode of ["ok", "fail"]) {
    const dir = project();
    writeFileSync(join(dir, "plan.md"), "# Plan");
    writeFileSync(join(dir, "job.cjs"), script);
    await lib.intake(dir, compute);
    assert.deepEqual(await lib.probe(dir, compute), []);
    assert.ok(JSON.parse(readFileSync(join(dir, ".research/environment.json"), "utf8")).experimentMachine.system);
    await lib.launch(dir, compute, { id: "main", command: `node job.cjs ${mode}`, maxHours: 0.01 }, 1);
    outcomes.push((await finish(dir, compute, "main")).status);
  }
  assert.deepEqual(outcomes, ["succeeded", "failed"]);
});

test("ssh: a machine that cannot be reached is reported", async () => {
  const compute = { kind: "ssh", command: ["false"], dir: "/workspace" } as const;
  assert.match((await lib.probe(project(), compute))[0]!, /Could not connect/);
});

test("ssh: a run goes on while the machine does not answer, but not for ever", async () => {
  const away = { kind: "ssh", command: ["false"], dir: "/workspace" } as const;
  assert.deepEqual(await lib.poll(project(), away, "main"), {
    status: "running",
    detail: "The remote machine does not answer.",
  });
  await assert.rejects(lib.poll(project(), away, "main", 30), /does not answer/);
});

test("local: a run that is alive after the computer slept is not lost", { concurrency: true }, async () => {
  const dir = project();
  const at = join(dir, ".research/runs/slept");
  mkdirSync(at);
  const beat = (heartbeat: number) =>
    writeFileSync(join(at, "status.json"), JSON.stringify({ attempt: 1, status: "running", heartbeat }));
  beat(Date.now() - 3_600_000);
  setTimeout(() => beat(Date.now()), 5_000);
  assert.equal((await lib.poll(dir, local, "slept")).status, "running");
});

test("local: no experiment starts on a full disk", async () => {
  const dir = project();
  await assert.rejects(
    lib.launch(dir, local, { id: "a", command: "node -v", maxHours: 1 }, 1, false, Infinity),
    /almost full/,
  );
  assert.equal(existsSync(join(dir, ".research/runs/a/status.json")), false);
});

test("only the end of a log is read, and no Python environment counts as the study's code", () => {
  const dir = project();
  const at = join(dir, ".research/runs/long");
  mkdirSync(at);
  writeFileSync(join(at, "log.txt"), `${"é".repeat(20_000)}the end`);
  const { detail } = lib.outcome(dir, "long", 1);
  assert.ok(detail.endsWith("the end") && detail.length < 4_100);
  mkdirSync(join(dir, "myenv"));
  writeFileSync(join(dir, "train.py"), "1");
  const { version } = lib.codeState(dir);
  writeFileSync(join(dir, "myenv/pyvenv.cfg"), "");
  writeFileSync(join(dir, "myenv/site.py"), "1");
  assert.equal(lib.codeState(dir).version, version);
});
