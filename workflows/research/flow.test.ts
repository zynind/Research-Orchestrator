// Runs the whole workflow with scripted agents and answers. Experiments, claims and memory are real.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const { Effect, Option, Schedule, Schema } = await import(
  new URL("../../t3code/apps/server/node_modules/effect/dist/index.js", import.meta.url).href
);

let definition: any;
let world: any;
const once = (name: string) => {
  assert.ok(!world.names.has(name), `step name used twice: ${name}`);
  world.names.add(name);
};
Object.assign(globalThis, {
  Effect, Option, Schedule, Schema,
  T3: {
    workflow: (_name: string, options: any, body: any) => (definition = { options, body }),
    step: (name: string, _options: any, work: any) => (once(name), work),
    sleep: (name: string) => (once(name), Effect.sleep("100 millis")),
    within: (_pool: string, _options: any, body: any) => body,
    title: () => Effect.void,
    tags: () => Effect.void,
    stop: (reason: string) => Effect.fail(new Error(`stopped: ${reason}`)),
    agent: (name: string, options: any) =>
      Effect.sync(() => {
        once(name);
        world.briefs[name] = options.brief;
        for (const choice of ["lead", "writer"]) if (options[choice]) world.chosen.push(`${choice} ${name}`);
        if (options.reviewOf) world.turns.push(options.reviewTurn);
        const value = world.agent(name, options.brief);
        Schema.decodeUnknownSync(options.returns)(value);
        return { thread: options.thread ?? { threadId: name }, value };
      }),
    ask: (name: string, options: any) =>
      Effect.sync(() => {
        once(name);
        const [choice, reason, act] = world.answers[name] ?? assert.fail(`unexpected question: ${name}`);
        act?.();
        const offered = options.choices.find((entry: any) => (entry.value ?? entry) === choice);
        assert.ok(offered, `${name} does not offer ${choice}: ${JSON.stringify(options.choices)}`);
        assert.ok(!offered.requireReason || reason, `${name} needs a reason for ${choice}`);
        world.asked[name] = options;
        return Option.some({ choice, reason });
      }),
  },
});
await import("../research.ts");

const work = { summary: "ok", decisions: [], next: "go" };
const experiment = (id: string, phase: string, mode = "ok") => ({
  id, phase, purpose: id, command: `node job.cjs ${mode}`, maxHours: 0.01,
});
const story = {
  ...work, title: "Does it work?", question: "Does it work?", whyItMatters: "People use it.", gap: "Nobody looked.",
  answer: "It does.", contributions: ["An answer"], findings: [{ finding: "It works", evidence: "0.5", limit: "One dataset" }],
  exhibits: [{ kind: "table", shows: "The scores", finding: "It works" }], alternatives: ["It is fast: not measured"],
};
const noSearch = { ideas: 0, goal: "", baseline: "", metric: "", higherIsBetter: true };
const decide = (decision: string, more: object = {}) => ({
  ...work, decision, question: "", experiments: [], drop: [], ...more,
});

async function play(options: {
  readonly analyses?: Record<string, unknown>;
  readonly answers?: Record<string, readonly [string, string?, (() => void)?]>;
  readonly agents?: Record<string, unknown>;
  readonly payload?: object;
  readonly main?: string;
}) {
  const dir = mkdtempSync(join(tmpdir(), "flow-"));
  writeFileSync(join(dir, "plan.md"), "# Plan");
  writeFileSync(
    join(dir, "job.cjs"),
    `const fs=require("node:fs"),d=process.env.RESEARCH_RUN_DIR;fs.appendFileSync(d+"/starts","x");
if(process.argv[2]==="broken"&&!fs.existsSync("fixed"))throw new Error("bug");
fs.writeFileSync(d+"/metrics.json",JSON.stringify({acc:Number(process.argv[3]||0.5)}));`,
  );
  world = {
    dir, names: new Set(), briefs: {}, asked: {}, turns: [], chosen: [],
    answers: { "approve-design/1": ["Approve"], "approve-main": ["Run"], "approve-paper-plan/1": ["Approve"], "approve-paper/1": ["Approve"], ...options.answers },
    agent: (name: string) => {
      const scripted = options.agents?.[name] ?? options.analyses?.[name];
      const given = typeof scripted === "function" ? scripted(dir) : scripted;
      if (given) return given;
      if (/\/council\/critic\//.test(name)) return { summary: "fine", accept: true, problems: [] };
      if (/\/council\/answer\//.test(name)) return { verdicts: [], missed: [] };
      if (/\/council\/check\//.test(name)) return { summary: "better", accept: true, open: [] };
      if (/\/review\/\d+$/.test(name)) return { complete: true, verdict: "approved", summary: "fine", issues: [] };
      if (name.endsWith("/repair")) {
        writeFileSync(join(dir, "fixed"), "");
        return { ...work, restart: false };
      }
      if (name.endsWith("/colab")) return { ...work, available: false };
      if (name.endsWith("/compare")) return { summary: "same", invalid: [] };
      if (name.startsWith("assess")) return { title: "Study", ...work, ready: true, missing: [] };
      if (name.startsWith("design"))
        return { ...work, experiments: [experiment("p", "pilot"), experiment("m", "main", options.main)], search: noSearch };
      if (name.startsWith("paper-plan")) return story;
      if (name === "further-analyses") return { ...work, analyses: [] };
      if (name.endsWith("/drafts")) return { summary: "as good", lost: [] };
      if (/^analyze\/pilot(\/\d+)?$/.test(name)) return decide("proceed");
      if (name.startsWith("analyze/")) return decide("finish");
      if (name === "final-analysis") {
        mkdirSync(join(dir, ".research/analysis"), { recursive: true });
        writeFileSync(
          join(dir, ".research/analysis/claims.json"),
          '[{"macro":"Acc","value":0.5,"digits":2,"source":".research/runs/m/metrics.json","path":"acc"}]',
        );
      }
      if (name === "paper") {
        writeFileSync(join(dir, "paper/refs.bib"), "@misc{a, title={A}, note={n}}");
        writeFileSync(
          join(dir, "paper/main.tex"),
          "\\documentclass{article}\\input{numbers}\\begin{document}\\resAcc\\ \\cite{a}\\bibliographystyle{plain}\\bibliography{refs}\\end{document}",
        );
      }
      return work;
    },
  };
  const program = definition.body({ project: dir, ...options.payload }, { id: "test" });
  const result: any = await Effect.runPromise(program as any).catch((error: unknown) => error);
  const starts = (id: string) => {
    const file = join(dir, ".research/runs", id, "starts");
    return existsSync(file) ? readFileSync(file, "utf8").length : 0;
  };
  return { ...world, result, starts };
}

test("a study runs from its plan to a compiled paper", async () => {
  const { result, starts, asked, dir, names, turns, chosen } = await play({});
  assert.ok(existsSync(result.pdf), String(result));
  assert.deepEqual([starts("p"), starts("m")], [1, 1]);
  assert.deepEqual(
    [...names].filter((name) => /^implement\/\w+(\/review\/1)?$/.test(name)),
    ["data", "methods", "pipeline"].flatMap((part) => [`implement/${part}`, `implement/${part}/review/1`]),
    "each part is reviewed before the next one starts",
  );
  assert.deepEqual(turns, turns.map((_, index) => index), "reviewers take turns");
  assert.deepEqual(chosen, ["lead literature", "writer paper", "writer paper/language"], "one finds the sources, the other writes");
  assert.ok(names.has("paper/worded/compile/check/1"), "the edited paper is checked again");
  assert.deepEqual(Object.keys(asked), ["approve-design/1", "approve-main", "approve-paper-plan/1", "approve-paper/1"]);
  assert.match(asked["approve-paper-plan/1"].data.body, /Main answer[\s\S]*It does\.[\s\S]*Limit: One dataset[\s\S]*Other stories/);
  assert.match(asked["approve-design/1"].data.body, /\*\*M\*\*: m/);
  assert.match(readFileSync(join(dir, "paper/numbers.tex"), "utf8"), /resAcc.*0\.50/);
});

test("without approvals nobody is asked, and a broken experiment is repaired", async () => {
  const { result, starts, asked, names } = await play({ payload: { checkpoints: false }, main: "broken" });
  assert.ok(existsSync(result.pdf), String(result));
  assert.deepEqual(asked, {});
  assert.ok(names.has("run/m/1/repair"));
  assert.equal(starts("m"), 2);
  assert.ok(![...names].some((name) => name.startsWith("code/main")  && name.includes("review")), "no code changed");
});

test("a repair that changes the code is reviewed, and the runs it makes wrong run again", async () => {
  const { result, starts, briefs, names, dir } = await play({
    main: "broken",
    agents: {
      "run/m/1/repair": (dir: string) => {
        writeFileSync(join(dir, "fixed"), "");
        writeFileSync(join(dir, "job.cjs"), `${readFileSync(join(dir, "job.cjs"), "utf8")}\n// repaired`);
        return { ...work, restart: true };
      },
      "code/main/1/compare": { summary: "The pilot used the bug.", invalid: ["p", "unknown"] },
    },
  });
  assert.ok(existsSync(result.pdf), String(result));
  assert.ok(names.has("code/main/1/review/1"));
  assert.match(briefs["code/main/1/compare"], /- p: \.research\/code\/\w{12}\//);
  assert.doesNotMatch(briefs["code/main/1/compare"], /- m: /, "m already ran with the repaired code");
  assert.deepEqual([starts("p"), starts("m")], [2, 2]);
  assert.ok(!names.has("code/main/2/compare"), "every run now has the same code");
  assert.match(readFileSync(join(dir, ".research/STATE.md"), "utf8"), /Run p again, because the code changed/);
});

test("the pilot analysis can drop a planned experiment", async () => {
  const { starts, asked } = await play({
    analyses: { "analyze/pilot": decide("add_experiments", { drop: ["m"], experiments: [experiment("m2", "main")] }) },
    answers: { "claims/unresolved/5": ["Stop"] },
  });
  assert.deepEqual([starts("m"), starts("m2")], [0, 1]);
  assert.match(asked["approve-main"].data.body, /Planned, but not run: 1/);
});

test("the author also gets minor issues of the paper, once", async () => {
  const minor = { complete: true, verdict: "approved", summary: "ok", issues: [{ severity: "minor", problem: "Dull title", evidence: "x:1", fix: "y" }] };
  const { result, briefs, names } = await play({ agents: { "paper/review/1": minor } });
  assert.ok(existsSync(result.pdf), String(result));
  assert.match(briefs["paper/fix/1"], /Dull title/);
  assert.ok(!names.has("paper/review/2"));
  assert.ok(existsSync(join(world.dir, ".research/preview/main-01.png")), "the reviewer sees the pages");
});

test("an answer to the analyst's question reaches it and can add experiments", async () => {
  const { result, briefs, starts } = await play({
    analyses: {
      "analyze/pilot": decide("ask_person", { question: "A or B?" }),
      "analyze/1": decide("ask_person", { question: "More seeds?" }),
      "analyze/2": decide("add_experiments", { experiments: [experiment("extra", "main"), experiment("m", "main")] }),
    },
    answers: {
      "approve-main": ["Answer", "Take B"],
      "approve-main/2": ["Run", "be quick"],
      "decide/1": ["Answer", "Yes, five more"],
    },
  });
  assert.ok(existsSync(result.pdf), String(result));
  assert.match(briefs["analyze/pilot/2"], /A or B\?[\s\S]*Take B/);
  assert.match(briefs["analyze/1"], /be quick/);
  assert.match(briefs["analyze/2"], /Yes, five more/);
  assert.deepEqual([starts("extra"), starts("m")], [1, 1], "an id runs once");
});

test("experiments stop at the most rounds allowed", async () => {
  const more = (id: string) => decide("add_experiments", { experiments: [experiment(id, "main")] });
  const { result, starts, briefs } = await play({
    payload: { maxRounds: 1 },
    analyses: { "analyze/1": more("x1"), "analyze/2": more("x2") },
  });
  assert.ok(existsSync(result.pdf), String(result));
  assert.match(briefs["analyze/2"], /No more experiments/);
  assert.deepEqual([starts("x1"), starts("x2")], [1, 0]);
});

test("missing inputs, revisions, open review issues and stopping are handled", async () => {
  const blocking = { complete: true, verdict: "changes_needed", summary: "no", issues: [{ severity: "blocking", problem: "Leak", evidence: "x:1", fix: "y" }] };
  const { result, asked, briefs, names } = await play({
    agents: {
      assess: { title: "Study", ...work, ready: false, missing: ["Data"] },
      ...Object.fromEntries([1, 2, 3].map((round) => [`design/review/${round}`, blocking])),
    },
    answers: {
      "inputs/1": ["Provided"],
      "approve-design/1": ["Revise", "Fewer seeds"],
      "approve-design/2": ["Stop", "Not now"],
    },
  });
  assert.match(asked["inputs/1"].data.body, /Data/);
  assert.match(asked["approve-design/1"].data.body, /Leak/);
  assert.match(briefs["design/revise/1"], /Fewer seeds/);
  assert.match(String(result), /stopped: Not now/);
  assert.ok(![...names].some((name) => name.startsWith("implement")));
});

test("a review that stopped halfway is finished by its reviewer, not fixed by the author", async () => {
  const half = { complete: false, verdict: "changes_needed", summary: "Read one file", issues: [{ severity: "blocking", problem: "Not checked", evidence: "", fix: "" }] };
  const whole = { complete: true, verdict: "approved", summary: "fine", issues: [] };
  const { names, asked } = await play({
    agents: {
      "design/review/1": half,
      "design/review/1/more/1": half,
      "design/review/1/more/2": whole,
      "implement/data/review/1": half,
      "implement/data/review/1/more/1": half,
      "implement/data/review/1/more/2": half,
    },
    answers: { "approve-main": ["Stop"] },
  });
  assert.ok(names.has("design/review/1/more/2"));
  assert.ok(![...names].some((name) => /^(design|implement\/data)\/fix/.test(name)));
  assert.doesNotMatch(asked["approve-design/1"].data.body, /not finished/);
  assert.ok(names.has("implement/methods"), "an unfinished review does not stop the study");
});

test("what the person repairs by hand is checked again", async () => {
  let looks = 0;
  const wrong = '[{"macro":"Acc","value":0.9,"digits":2,"source":".research/runs/m/metrics.json","path":"acc"}]';
  const file = () => join(world.dir, ".research/analysis/claims.json");
  const { result, asked } = await play({
    agents: { "final-analysis": { get summary() { mkdirSync(join(world.dir, ".research/analysis"), { recursive: true }); writeFileSync(file(), wrong); return "ok"; }, decisions: [], next: "" } },
    answers: {
      "claims/unresolved/5": ["Fixed", undefined, () => looks++],
      "claims/unresolved/6": ["Fixed", undefined, () => writeFileSync(file(), wrong.replace("0.9", "0.5"))],
    },
  });
  assert.equal(looks, 1);
  assert.match(asked["claims/unresolved/6"].data.body, /claims 0.9/);
  assert.ok(existsSync(result.pdf), String(result));
});

test("a failed Colab experiment is repaired and tried again", async () => {
  const { result, names, starts } = await play({
    payload: { compute: { kind: "colab" } },
    agents: Object.fromEntries(
      ["p/1", "m/2"].map((run) => [
        `run/${run}/colab`,
        (dir: string) => {
          writeFileSync(join(dir, ".research/runs", run.split("/")[0]!, "metrics.json"), '{"acc":0.5}');
          return { ...work, available: true };
        },
      ]).concat([["run/m/1/colab", { ...work, available: true }]] as any),
    ),
  });
  assert.ok(existsSync(result.pdf), String(result));
  assert.ok(names.has("run/m/1/repair") && names.has("run/m/2/result"));
  assert.equal(starts("m"), 0);
});

test("Colab without its tools ends as failed experiments, not as invented results", async () => {
  const { dir } = await play({
    payload: { compute: { kind: "colab" } },
    answers: { "claims/unresolved/5": ["Stop"] },
  });
  assert.match(readFileSync(join(dir, ".research/STATE.md"), "utf8"), /m: failed \(No readable metrics.json/);
});

/** A study whose design asks for a search with these scores, one per idea. */
const searching = (scores: ReadonlyArray<number>, search: object = {}) => ({
  design: {
    ...work,
    experiments: [experiment("p", "pilot"), experiment("m", "main")],
    search: { ideas: scores.length, goal: "Beat p", baseline: "p", metric: "acc", higherIsBetter: true, ...search },
  },
  ...Object.fromEntries(
    scores.map((score, index) => [
      `explore/${index + 1}`,
      // Every idea claims the same id and to be a main experiment; the program decides both.
      { ...work, hypothesis: `Guess ${index + 1}`, experiments: [experiment("mine", "main", `ok ${score}`)] },
    ]),
  ),
});

test("a search tries ideas in turn, and the program picks the best score", async () => {
  const { result, starts, briefs, dir, asked } = await play({ agents: searching([0.6, 0.8, 0.7]) });
  assert.ok(existsSync(result.pdf), String(result));
  assert.deepEqual([1, 2, 3].map((round) => starts(`idea-${round}`)), [1, 1, 1]);
  assert.equal(starts("mine"), 0);
  assert.match(briefs["explore/2"], /\| idea-1 \(best\) \| 0\.6 \| Guess 1 \|/);
  assert.match(briefs["analyze/pilot"], /picked idea-2 by its validation score/);
  assert.match(readFileSync(join(dir, ".research/ideas.md"), "utf8"), /idea-2 \(best\) \| 0\.8/);
  assert.match(asked["approve-design/1"].data.body, /Up to 3 ideas/);
});

test("a search that finds nothing better says so, also when lower is better", async () => {
  const { briefs, dir } = await play({ agents: searching([0.6, 0.7], { higherIsBetter: false }) });
  assert.match(briefs["analyze/pilot"], /None beat p/);
  assert.match(readFileSync(join(dir, ".research/ideas.md"), "utf8"), /\| p \(best\) \| 0\.5/);
});

test("a search without a score to beat does not start", async () => {
  const { result, briefs, names } = await play({ agents: searching([0.6], { metric: "val.f1" }) });
  assert.ok(existsSync(result.pdf), String(result));
  assert.ok(!names.has("explore/1"));
  assert.match(briefs["analyze/pilot"], /p has no number at val\.f1/);
});

test("further analyses are carried out only when their files exist", async () => {
  const analysis = (question: string, file: string) => ({ question, method: "count", files: [file] });
  const { briefs, dir } = await play({
    agents: {
      "further-analyses": {
        ...work,
        analyses: [analysis("Errors per class?", ".research/runs/m/metrics.json"), analysis("Attention maps?", ".research/runs/m/attention.npy")],
      },
    },
  });
  assert.match(briefs["final-analysis"], /Errors per class\?/);
  assert.doesNotMatch(briefs["final-analysis"], /Attention maps/);
  assert.match(readFileSync(join(dir, ".research/STATE.md"), "utf8"), /Not possible with the files[\s\S]*Attention maps/);
});

test("the analysis judges whether the results carry a paper, and adds what is missing", async () => {
  const weak = { story: "Topics help.", enough: false, missing: ["No run without topics"] };
  const { briefs, starts, asked } = await play({
    analyses: {
      "analyze/pilot": decide("proceed", { paper: weak }),
      "analyze/1": decide("add_experiments", { paper: weak, experiments: [experiment("without-topics", "main")] }),
      "analyze/2": decide("finish", { paper: { story: "Topics help a little.", enough: true, missing: ["One dataset"] } }),
    },
  });
  assert.match(briefs["analyze/1"], /enough for a paper/);
  assert.match(asked["approve-main"].data.body, /Not enough for a paper yet[\s\S]*No run without topics/);
  assert.equal(starts("without-topics"), 1);
  assert.match(briefs["paper-plan"], /Topics help a little\.[\s\S]*One dataset/);
});

test("the person can ask for another story before the paper is written", async () => {
  const { briefs, names, asked } = await play({
    answers: { "approve-paper-plan/1": ["Revise", "Tell how fast it is."], "approve-paper-plan/2": ["Approve"] },
    agents: { "paper-plan/revise/1": { ...story, answer: "It is fast." } },
  });
  assert.match(briefs["paper-plan/revise/1"], /Tell how fast it is\./);
  assert.match(asked["approve-paper-plan/2"].data.body, /It is fast\./);
  assert.match(briefs.paper, /Tell the story of \.research\/paper-plan\.md/);
  assert.ok(names.has("paper-plan/review/1"), "another agent reviews the plan");
});

test("what a revision of the paper lost is brought back", async () => {
  const minor = { complete: true, verdict: "approved", summary: "ok", issues: [{ severity: "minor", problem: "Long", evidence: "x:1", fix: "y" }] };
  const { result, briefs, names, dir } = await play({
    agents: {
      "paper/review/1": minor,
      "paper/fix/1": (dir: string) => {
        const file = join(dir, "paper/main.tex");
        writeFileSync(file, readFileSync(file, "utf8").replace("\\resAcc", "Shorter. \\resAcc"));
        return work;
      },
      "paper/drafts": { summary: "one loss", lost: ["The limitation about one dataset is gone."] },
    },
  });
  assert.ok(existsSync(result.pdf), String(result));
  const [, before, after] = /drafts\/(\w{12})\/[\s\S]*drafts\/(\w{12})\//.exec(briefs["paper/drafts"])!;
  assert.notEqual(before, after);
  assert.doesNotMatch(readFileSync(join(dir, `.research/drafts/${before}/main.tex`), "utf8"), /Shorter/);
  assert.match(briefs["paper/restore"], /limitation about one dataset/);
  assert.ok(names.has("paper/restored/compile/check/1"), "the restored paper is checked again");
});

test("the council's criticism is tested by the other critics before the writer has to answer it", async () => {
  const problem = (text: string, severity = "blocking") => ({ severity, place: "Figure 1", problem: text, evidence: "seen", fix: "draw it again" });
  const { result, briefs, asked, names, turns } = await play({
    agents: {
      "paper/council/critic/evidence": { summary: "weak", accept: false, problems: [problem("Claim too strong")] },
      "paper/council/critic/visuals": { summary: "hidden", accept: false, problems: [problem("The legend covers data"), problem("Wrong colour", "minor")] },
      "paper/council/answer/evidence": { verdicts: [{ id: 2, stands: true, reason: "yes" }, { id: 3, stands: false, reason: "It is readable" }, { id: 1, stands: false, reason: "my own" }], missed: [] },
      "paper/council/answer/visuals": { verdicts: [{ id: 1, stands: false, reason: "The text says may" }], missed: [] },
      "paper/council/answer/story": { verdicts: [{ id: 1, stands: true, reason: "yes" }, { id: 2, stands: true, reason: "yes" }, { id: 3, stands: false, reason: "no" }], missed: [problem("No closest work")] },
      "paper/council/check/visuals/1": { summary: "no", accept: false, open: ["The legend still covers data"] },
      "paper/council/check/visuals/2": { summary: "no", accept: false, open: ["The legend still covers data"] },
    },
  });
  assert.ok(existsSync(result.pdf), String(result));
  assert.doesNotMatch(briefs["paper/council/answer/evidence"], /Claim too strong/, "nobody votes on its own");
  assert.doesNotMatch(briefs["paper/council/answer/evidence"], /visuals/, "nor hears whose it is");
  const answer = briefs["paper/council/fix/1"];
  assert.match(answer, /Claim too strong[\s\S]*The text says may/, "a disputed one comes with the objection");
  assert.match(answer, /legend covers data/);
  assert.match(answer, /No closest work/);
  assert.doesNotMatch(answer, /Wrong colour/, "one that all others refute is dropped");
  assert.match(briefs["paper/council/fix/2"], /legend still covers data/);
  assert.ok(!names.has("paper/council/fix/3"));
  assert.match(asked["approve-paper/1"].data.body, /2 of 3 critics would accept[\s\S]*legend still covers data/);
  assert.deepEqual(turns, turns.map((_: unknown, index: number) => index), "the critics take turns too");
});

test("a paper that was reviewed before there was a council is not judged again", async () => {
  const { result, names } = await play({
    agents: {
      paper: (dir: string) => {
        const file = join(dir, ".research/log.json");
        const log = JSON.parse(readFileSync(file, "utf8"));
        writeFileSync(file, JSON.stringify([...log, { ...log[0], key: "paper/review/1" }]));
        return undefined;
      },
    },
  });
  assert.ok(existsSync(result.pdf), String(result));
  assert.ok(![...names].some((name) => name.startsWith("paper/council/critic") || name === "paper/language"));
});

test("one critic alone cannot drop a problem, and one that is not content is not counted as content", async () => {
  const problem = (text: string) => ({ severity: "blocking", place: "Results", problem: text, evidence: "seen", fix: "repair" });
  const refuse = (id: number) => ({ id, stands: false, reason: "no" });
  const { briefs } = await play({
    agents: {
      "paper/council/critic/evidence": { summary: "weak", accept: false, problems: [problem("Leak")] },
      // The other one forgets to vote, and this one votes twice.
      "paper/council/answer/story": { verdicts: [refuse(1), refuse(1)], missed: [problem("No closest work")] },
    },
  });
  assert.match(briefs["paper/council/fix/1"], /Leak/);
  assert.match(briefs["paper/council/check/story/1"], /No closest work/, "who found it also checks it");
  const calm = await play({ agents: { "paper/council/critic/story": { summary: "dull", accept: false, problems: [] } } });
  assert.match(calm.asked["approve-paper/1"].data.body, /2 of 3 critics would accept/);
});
