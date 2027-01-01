import * as lib from "./research/lib.ts";
import { COUNCIL, ENOUGH, LANGUAGE, PLAN_PAPER, WRITING } from "./research/writing.ts";

const { workflow, step, agent, ask, sleep, stop, title, tags, within } = T3;

// ---------------------------------------------------------------- shapes

const Compute = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("local") }),
  Schema.Struct({
    kind: Schema.Literal("ssh"),
    /** The ssh command as a list, such as ["ssh", "-p", "22", "root@host"]. */
    command: Schema.Array(Schema.String),
    dir: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("colab") }),
]);

const Report = {
  summary: Schema.String,
  decisions: Schema.Array(Schema.String),
  next: Schema.String,
};
const Work = Schema.Struct(Report);
const Assessment = Schema.Struct({
  title: Schema.String,
  ...Report,
  ready: Schema.Boolean,
  missing: Schema.Array(Schema.String),
});
const Experiment = Schema.Struct({
  // It names a folder.
  id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]*$/)),
  phase: Schema.Literals(["pilot", "main"]),
  purpose: Schema.String,
  command: Schema.String,
  maxHours: Schema.Number,
});
const Design = Schema.Struct({
  ...Report,
  experiments: Schema.Array(Experiment),
  /** The search for a better method that the study asks for. ideas is 0 when it asks for none. */
  search: Schema.Struct({
    ideas: Schema.Number,
    goal: Schema.String,
    baseline: Schema.String,
    metric: Schema.String,
    higherIsBetter: Schema.Boolean,
  }),
});
const Idea = Schema.Struct({
  ...Report,
  hypothesis: Schema.String,
  /** The one experiment that tests the idea; empty when no idea is worth its cost any more. */
  experiments: Schema.Array(Experiment),
});
const Ranking = Schema.Struct({
  best: Schema.String,
  baseline: Schema.NullOr(Schema.Number),
  table: Schema.String,
});
const FurtherAnalysis = Schema.Struct({
  question: Schema.String,
  method: Schema.String,
  files: Schema.Array(Schema.String),
});
const FurtherAnalyses = Schema.Struct({ ...Report, analyses: Schema.Array(FurtherAnalysis) });
const Selection = Schema.Struct({
  accepted: Schema.Array(FurtherAnalysis),
  rejected: Schema.Array(FurtherAnalysis),
});
/** What the paper will say, before anyone writes it. */
const PaperPlan = Schema.Struct({
  ...Report,
  title: Schema.String,
  question: Schema.String,
  whyItMatters: Schema.String,
  gap: Schema.String,
  /** The one answer the paper gives, or the solution it offers. */
  answer: Schema.String,
  contributions: Schema.Array(Schema.String),
  findings: Schema.Array(
    Schema.Struct({ finding: Schema.String, evidence: Schema.String, limit: Schema.String }),
  ),
  exhibits: Schema.Array(
    Schema.Struct({ kind: Schema.Literals(["figure", "table"]), shows: Schema.String, finding: Schema.String }),
  ),
  /** Other stories the results could carry, each with why it was not chosen. */
  alternatives: Schema.Array(Schema.String),
});
const DraftComparison = Schema.Struct({ summary: Schema.String, lost: Schema.Array(Schema.String) });
const Review = Schema.Struct({
  /** Whether the reviewer got through every check it was given. */
  complete: Schema.Boolean,
  verdict: Schema.Literals(["approved", "changes_needed"]),
  summary: Schema.String,
  issues: Schema.Array(
    Schema.Struct({
      severity: Schema.Literals(["blocking", "minor"]),
      problem: Schema.String,
      evidence: Schema.String,
      fix: Schema.String,
    }),
  ),
});
const Problem = Schema.Struct({
  severity: Schema.Literals(["blocking", "minor"]),
  /** The section, figure, or page. */
  place: Schema.String,
  problem: Schema.String,
  evidence: Schema.String,
  fix: Schema.String,
});
const Critique = Schema.Struct({ summary: Schema.String, accept: Schema.Boolean, problems: Schema.Array(Problem) });
const CrossExamination = Schema.Struct({
  verdicts: Schema.Array(Schema.Struct({ id: Schema.Number, stands: Schema.Boolean, reason: Schema.String })),
  missed: Schema.Array(Problem),
});
const Recheck = Schema.Struct({
  summary: Schema.String,
  accept: Schema.Boolean,
  /** What is still wrong, each in one sentence for the person. */
  open: Schema.Array(Schema.String),
});
const Analysis = Schema.Struct({
  ...Report,
  decision: Schema.Literals(["proceed", "add_experiments", "finish", "ask_person"]),
  question: Schema.String,
  experiments: Schema.Array(Experiment),
  /** Ids of planned main experiments that should not run after all. */
  drop: Schema.Array(Schema.String),
  /** Whether the results carry a paper. A study from before this question has none. */
  paper: Schema.optional(
    Schema.Struct({ story: Schema.String, enough: Schema.Boolean, missing: Schema.Array(Schema.String) }),
  ),
});
const Repair = Schema.Struct({ ...Report, restart: Schema.Boolean });
const ColabRun = Schema.Struct({ ...Report, available: Schema.Boolean });
const Comparison = Schema.Struct({ summary: Schema.String, invalid: Schema.Array(Schema.String) });
const RunState = Schema.Struct({
  status: Schema.Literals(["running", "succeeded", "failed", "lost"]),
  detail: Schema.String,
  metrics: Schema.optional(Schema.String),
});
const CodeState = Schema.Struct({
  version: Schema.String,
  runs: Schema.Array(Schema.Struct({ id: Schema.String, version: Schema.String })),
});
const Problems = Schema.Array(Schema.String);

// ---------------------------------------------------------------- briefs

const common = (project: string) => `You are one of several agents working on the research project in the folder ${project}. A program coordinates you: it starts you for one stage, runs the experiments, and keeps the shared memory.

- Every path here is relative to that folder. It is all there is: do not look for the project anywhere else, and write nothing outside it.
- Read .research/STATE.md first, when it is there. It holds what is done, what was decided, and what comes next. The coordinator writes it from the summary, decisions and next step you submit, so do not edit it. Write them for an agent that has seen nothing else.
- .research/instructions.md, when it is there, holds what the person asks for. Read it again at the start of every turn. It overrides the plan, and a later entry overrides an earlier one.
- The person can write to you in this thread at any time. Follow what they say, and add anything that also concerns later work to .research/instructions.md as a new list item at the end, so that the next agents follow it too.
- .research/sources/ holds the input documents as Markdown. .research/environment.json describes this computer and, when experiments run on another machine, that machine too.
- Never invent data, results, or references. If something is missing, say so in your result.
- Keep the original input files unchanged.
- Metrics, results, predictions and logs can be large and would fill your context. Never print or read one whole: take the numbers you need with a short script.
- Do not start experiments that take longer than 10 minutes. The coordinator runs those.
- A download must continue where it stopped when it is started again, and must give up and retry when no data arrives for a minute. Check the size or checksum of the file before you use it.
- Stop only processes you started yourself, by their process id. Never stop one by its name (pkill, killall): the person and the coordinator run programs on this computer too.`;

const RULES = `Each experiment has an id (letters, digits, - and _; people read it as its name, so use whole words, such as prepare-pilot-data), a phase (pilot or main), its purpose, one shell command that runs from the project folder, and maxHours, a hard time limit.

- The command must work unattended and use the environment the code sets up, such as "uv run python experiments/train.py --condition A --seed 1".
- It gets the folder RESEARCH_RUN_DIR and must write metrics.json there as its last action: plain JSON with every number the analysis needs. Without that file the experiment counts as failed. Its key "summary" is an object with the few numbers that matter most, under short plain names, such as {"macro_f1 raw": 0.81}.
- Everything the analysis or a figure may need later is saved there too, as small CSV or JSON files outside checkpoints/: the prediction for every evaluated example (its id, label, prediction, and score) and the training curve per epoch.
- A pilot reports validation metrics only. Test data is touched by main experiments alone.
- It must save checkpoints to RESEARCH_RUN_DIR/checkpoints and continue from them when it is started again.
- Split work so that one experiment takes at most a few hours. Prefer one experiment per condition and seed.`;

const list = (lines: ReadonlyArray<string>) => lines.map((line) => `- ${line}`).join("\n");
const BLOCKING =
  "when it would make a result wrong, unfair, or impossible to reproduce, or when a claim lacks evidence";
const reviewTask = (what: string, checks: ReadonlyArray<string>, blocking = BLOCKING) =>
  [
    `Review another agent's work: ${what}`,
    `Check by reading the files and running quick commands, not by trusting its summary:\n${list(checks)}`,
    `Change no project file. An issue is "blocking" only ${blocking}. List everything else worth improving as "minor". Name the file and line as evidence. Approve when nothing is blocking.`,
    "Go through every check before you submit. A check you have not done is work left for you, not an issue: do it, and set complete to false only when something outside your control stops you.",
  ].join("\n\n");

/** The parts of the implementation, in the order they are built and reviewed. */
const PARTS = [
  {
    key: "data",
    stage: "the data and preprocessing",
    task: "Part 1 of 3, the data: the environment, data loading, the splits, preprocessing, and tests for them. Do not write the later parts yet. If the study needs no data, say so in your summary.",
    checks: [
      "Splits, preprocessing, and vocabulary or threshold fitting do not leak validation or test data.",
      "The data is what .research/plan.md describes: check columns, labels, counts, and duplicates across splits.",
      "The tests pass.",
    ],
  },
  {
    key: "methods",
    stage: "the models and methods",
    task: "Part 2 of 3, the methods: the models, baselines, and every condition in .research/plan.md, with tests. Do not write the training and evaluation pipeline yet.",
    checks: [
      "Each model and method matches .research/plan.md and the paper it comes from; open that paper to compare.",
      "The conditions differ only in what the plan compares.",
      "The tests pass.",
    ],
  },
  {
    key: "pipeline",
    stage: "the training and evaluation pipeline",
    task: "Part 3 of 3, the pipeline: training, evaluation, metrics, checkpoints, and the exact commands of the experiments, with tests for the metrics. Before you submit, run the tests and one tiny end-to-end run on a small sample into a temporary RESEARCH_RUN_DIR, then remove that folder.",
    checks: [
      "No validation or test data leaks into training, model selection, or thresholds anywhere in the finished code.",
      "The code does what .research/plan.md says for every condition, and every experiment command exists.",
      "Metrics are computed correctly; recompute one by hand on a small sample.",
      "Seeds, checkpoints, and resuming work, and metrics.json is written last.",
      "Each run saves its predictions per example and its training curve in RESEARCH_RUN_DIR, outside checkpoints/, and a pilot does not touch the test data.",
      "The tests pass.",
    ],
  },
] as const;

// ---------------------------------------------------------------- what a person reads before deciding

const part = (heading: string, lines: ReadonlyArray<string>) =>
  lines.length === 0 ? "" : `**${heading}**\n\n${list(lines)}`;
/** An id as a person reads it, as the app shows it too. */
const readable = (id: string) => id.charAt(0).toUpperCase() + id.slice(1).replace(/[-_]+/g, " ");
const experimentsPart = (heading: string, experiments: ReadonlyArray<typeof Experiment.Type>) => {
  const shown = experiments.slice(0, 8).map(({ id, purpose }) => `**${readable(id)}**: ${purpose}`);
  const hours = experiments.reduce((total, { maxHours }) => total + maxHours, 0);
  return part(`${heading}: ${experiments.length}, at most ${Number(hours.toFixed(1))} hours`, [
    ...shown,
    ...(experiments.length > shown.length ? [`and ${experiments.length - shown.length} more`] : []),
  ]).replace(/^.*: 0,.*$/, "");
};
const page = (...parts: ReadonlyArray<string>) => parts.filter(Boolean).join("\n\n");
const paperPart = ({ paper }: typeof Analysis.Type) =>
  paper === undefined
    ? ""
    : page(
        `**${paper.enough ? "Enough for a paper" : "Not enough for a paper yet"}**\n\n${paper.story}`,
        part("Still missing", paper.missing),
      );

const COMPUTE = {
  local: "Experiments run on this computer. Size them for .research/environment.json.",
  ssh: "Experiments run on a remote Linux machine over SSH. The coordinator copies this folder there, except .git, .venv and .research/runs, so commands must create their environment there. This computer is only for small checks.",
  colab: "Experiments run in Google Colab through the Colab MCP tools (open_colab_browser_connection and those it unlocks), one session at a time.",
} as const;

/** The next experiment starts only at a look, so looks stay close together against how long this one takes. */
const pause = (look: number) =>
  look <= 2 ? "5 seconds" : look <= 6 ? "15 seconds" : look <= 15 ? "1 minute" : look <= 30 ? "2 minutes" : "5 minutes";
const FIXES = 2;
/** The most ideas a search tries, and the most further analyses of finished runs. */
const IDEAS = 8;
const ANALYSES = 4;

const run = <A>(work: () => A | Promise<A>) =>
  Effect.tryPromise({
    try: async () => await work(),
    catch: (error) => new Error(error instanceof Error ? error.message : String(error)),
  });

// ---------------------------------------------------------------- workflow

workflow(
  "research",
  {
    // Raise it when a question's choices change: a run already waiting would refuse every answer.
    version: 8,
    payload: Schema.Struct({
      /** Absolute path of the project folder. It holds at least the research plan. */
      project: Schema.String,
      compute: Schema.optional(Compute),
      /** false: decide without asking at the checkpoints. */
      checkpoints: Schema.optional(Schema.Boolean),
      /** The most rounds of additional experiments after the main ones. */
      maxRounds: Schema.optional(Schema.Number),
      /** The paper's language. */
      language: Schema.optional(Schema.String),
    }),
    returns: Schema.Struct({
      pdf: Schema.String,
      summary: Schema.String,
      uncheckedCitations: Problems,
    }),
    asks: { checkpoint: "Research approval" },
    onEnd: (payload, { outcome }) =>
      outcome === "completed"
        ? Effect.void
        : run(() => lib.stopAll(payload.project, payload.compute ?? { kind: "local" })),
  },
  Effect.fn(function* (payload) {
    const { project } = payload;
    const brief = (...parts: ReadonlyArray<string>) => [common(project), ...parts].filter(Boolean).join("\n\n");
    const compute = payload.compute ?? { kind: "local" as const };
    const checkpoints = payload.checkpoints ?? true;
    const maxRounds = payload.maxRounds ?? 3;
    const language = payload.language ?? "English";
    const options = { project, runtimeMode: "full-access", timeout: "24 hours" } as const;

    const remember = (key: string, stage: string, work: typeof Work.Type) =>
      step(
        `memory/${key}`,
        { returns: Schema.Void },
        run(() => lib.remember(project, { key, stage, ...work })),
      );

    /** What the last review still found blocking when its fixes ran out. */
    let unsettled: ReadonlyArray<string> = [];
    /** Counts the reviews, so that the other providers take turns. */
    let reviews = 0;

    /** Has another provider's model review `thread`'s work and its author fix what blocks. */
    const reviewed = Effect.fn(function* (
      key: string,
      stage: string,
      thread: any,
      what: string,
      checks: ReadonlyArray<string>,
      returns: any = Work,
      first?: any,
      how: {
        /** When an issue blocks, in place of the usual rule. */
        readonly blocking?: string;
        /** Whether the author also gets the minor issues once nothing blocks. */
        readonly polish?: boolean;
        /** Work of the coordinator before each look, by its step name. */
        readonly before?: (round: number) => any;
      } = {},
    ) {
      let latest = first;
      unsettled = [];
      for (let round = 1; ; round++) {
        if (how.before) yield* how.before(round);
        let review = yield* agent(`${key}/review/${round}`, {
          ...options,
          title: `Review: ${stage} (${round})`,
          reviewOf: thread,
          reviewTurn: reviews++,
          brief: brief(reviewTask(what, checks, how.blocking)),
          returns: Review,
        });
        for (let more = 1; !review.value.complete && more <= FIXES; more++) {
          review = yield* agent(`${key}/review/${round}/more/${more}`, {
            thread: review.thread,
            timeout: options.timeout,
            brief: "You submitted this review before it was finished. Do the checks that are left now, then submit the whole review again.",
            returns: Review,
          });
        }
        if (!review.value.complete) {
          // The author cannot fix a review, so the person hears that this one is missing.
          unsettled = [`The review was not finished: ${review.value.summary}`];
          yield* remember(`${key}/review/${round}`, `Review of ${stage}, round ${round}`, {
            summary: review.value.summary,
            decisions: [`${stage} was not fully reviewed.`],
            next: `Continue after ${stage}.`,
          });
          return latest;
        }
        const blocking = review.value.issues.filter((issue) => issue.severity === "blocking");
        const settled = review.value.verdict === "approved" || blocking.length === 0;
        yield* remember(`${key}/review/${round}`, `Review of ${stage}, round ${round}`, {
          summary: [
            review.value.summary,
            ...review.value.issues.map((issue) => `- ${issue.severity}: ${issue.problem}`),
          ].join("\n"),
          decisions:
            !settled && round > FIXES
              ? blocking.map((issue) => `Open after ${FIXES} fixes: ${issue.problem}`)
              : [],
          next: settled || round > FIXES ? `Continue after ${stage}.` : `Fix the review of ${stage}.`,
        });
        if (!settled && round > FIXES) unsettled = blocking.map((issue) => issue.problem);
        const polishing = settled && how.polish === true && review.value.issues.length > 0;
        if (!polishing && (settled || round > FIXES)) return latest;
        const fixed = yield* agent(`${key}/fix/${round}`, {
          thread,
          timeout: options.timeout,
          brief: `A reviewer looked at your work. Fix each blocking issue, or explain in your summary why it is not one. Fix the minor ones too where that does not weaken the work. Submit your complete updated result. Its summary describes the whole work as it now is, for a person who has not seen the review.\n\n${JSON.stringify(review.value.issues, null, 2)}`,
          returns,
        });
        latest = fixed.value;
        yield* remember(`${key}/fix/${round}`, `${stage}, fix ${round}`, fixed.value);
        if (polishing) return latest;
      }
    });

    const checkpoint = Effect.fn(function* (
      key: string,
      heading: string,
      choices: ReadonlyArray<string>,
      body: string,
    ) {
      const answer = yield* ask(key, {
        title: heading,
        kind: "checkpoint",
        choices: [
          ...choices.map((value) => ["Revise", "Answer"].includes(value) ? { value, requireReason: true } : value),
          "Stop",
        ],
        data: { body },
      });
      const { choice, reason } = Option.getOrThrow(answer);
      if (choice === "Stop") return yield* stop(reason ?? `Stopped at: ${heading}`);
      return { choice, reason: reason ?? "" };
    });

    /** The last attempt of each experiment, and what the metrics of its successful run hash to. */
    const attempts = new Map<string, number>();
    const metrics: Record<string, string> = {};

    /** One attempt in Colab, which only an agent can reach. */
    const inColab = Effect.fn(function* (
      experiment: typeof Experiment.Type,
      base: string,
      attempt: number,
      fresh: boolean,
      thread: any,
    ) {
      yield* step(
        `${base}/${attempt}/start`,
        { returns: Schema.Void },
        run(() => lib.prepare(project, experiment.id, attempt, fresh)),
      );
      const ran = yield* agent(`${base}/${attempt}/colab`, {
        ...(thread === undefined
          ? { ...options, title: `Colab experiment: ${readable(experiment.id)}` }
          : { thread, timeout: options.timeout }),
        quiet: "30 minutes",
        brief: brief(
          `Run this experiment in Google Colab with the Colab MCP tools, wait for it to finish, and copy its metrics.json, its log.txt, and the other small result files to .research/runs/${experiment.id}/. Use the code as it is in this folder now${
            fresh ? ", and start without old checkpoints" : ""
          }. Never write metrics.json yourself: it only counts when the experiment wrote it. Call open_colab_browser_connection first: it opens a notebook in the browser of this computer, where the person may have to sign in to Google. When it returns false, wait a minute and call it again, up to 10 times. available is false only when the Colab tools are not there or the connection never opened; then submit without a metrics file.`,
          JSON.stringify(experiment, null, 2),
        ),
        returns: ColabRun,
      });
      const state = yield* step(
        `${base}/${attempt}/result`,
        { returns: RunState },
        run(() => lib.outcome(project, experiment.id, 0)),
      );
      return { state, thread: ran.thread, available: ran.value.available };
    });

    /** Starts one attempt on this computer or over SSH and waits for its end. */
    const onMachine = Effect.fn(function* (
      experiment: typeof Experiment.Type,
      base: string,
      attempt: number,
      fresh: boolean,
    ) {
      yield* step(
        `${base}/${attempt}/start`,
        {
          returns: Schema.Void,
          // Copying to a remote machine waits out a lost connection for some 20 minutes.
          retry: compute.kind === "ssh" ? { times: 8, schedule: Schedule.exponential("5 seconds") } : { times: 2 },
        },
        run(() => lib.launch(project, compute, experiment, attempt, fresh)),
      );
      let state: typeof RunState.Type = { status: "running", detail: "" };
      let unreachable = 0;
      for (let look = 1; state.status === "running"; look++) {
        yield* sleep(`${base}/${attempt}/wait/${look}`, pause(look));
        state = yield* step(
          `${base}/${attempt}/look/${look}`,
          { returns: RunState, retry: { times: 5, schedule: Schedule.exponential("2 seconds") } },
          run(() => lib.poll(project, compute, experiment.id, unreachable)),
        );
        unreachable = state.status === "running" && state.detail !== "" ? unreachable + 1 : 0;
      }
      return state;
    });

    /** Runs one experiment to its end; its code's author repairs it when it fails. */
    const execute = Effect.fn(function* (
      experiment: typeof Experiment.Type,
      coder: any,
      invalid: boolean,
    ) {
      const base = `run/${experiment.id}`;
      let fresh = invalid;
      let failures = 0;
      let colab: any;
      for (let tries = 1; ; tries++) {
        const attempt = (attempts.get(experiment.id) ?? 0) + 1;
        attempts.set(experiment.id, attempt);
        delete metrics[experiment.id];
        let state: typeof RunState.Type;
        let repairable = true;
        if (compute.kind === "colab") {
          const ran = yield* inColab(experiment, base, attempt, fresh, colab);
          colab = ran.thread;
          state = ran.state;
          repairable = ran.available;
        } else state = yield* onMachine(experiment, base, attempt, fresh);
        if (state.status === "succeeded") {
          if (state.metrics) metrics[experiment.id] = state.metrics;
          return state;
        }
        fresh = false;
        // A run lost to a restart continues from its checkpoint; that is no fault of its code.
        if (state.status === "lost" && tries < 10) continue;
        failures++;
        if (!repairable || failures > FIXES || tries >= 10) return state;
        const repaired = yield* agent(`${base}/${attempt}/repair`, {
          thread: coder,
          timeout: options.timeout,
          brief: `Experiment ${experiment.id} failed. Find the cause and fix the code so that the same command works. Do not change what the experiment measures, and do not write its results yourself. The coordinator starts it again, and another agent reviews your change. It continues from its checkpoints; set restart to true when your fix makes them wrong, and it starts from the beginning.\n\nCommand: ${experiment.command}\nFull log: .research/runs/${experiment.id}/log.txt\n\n${state.detail}`,
          returns: Repair,
        });
        fresh = repaired.value.restart;
        yield* remember(`${base}/${attempt}/repair`, `Repair of ${experiment.id}`, repaired.value);
      }
    });

    const used = new Set<string>();
    /** Every experiment that ran, to run it again when its code turns out to have changed. */
    const ran = new Map<string, typeof Experiment.Type>();
    const batch = Effect.fn(function* (
      key: string,
      experiments: ReadonlyArray<typeof Experiment.Type>,
      coder: any,
      again = false,
    ) {
      const lines: string[] = [];
      for (const experiment of experiments) {
        if (!again && used.has(experiment.id)) {
          lines.push(`- ${experiment.id}: not run again, because an experiment with this id already ran`);
          continue;
        }
        used.add(experiment.id);
        ran.set(experiment.id, experiment);
        const state = yield* within(
          `research-${compute.kind}`,
          { limit: 1 },
          execute(experiment, coder, again),
        );
        lines.push(
          `- ${experiment.id}: ${state.status}${state.detail ? ` (${state.detail.split("\n")[0]})` : ""}`,
        );
      }
      yield* remember(key, `Experiments: ${key}`, {
        summary: `${lines.join("\n")}\n\nEach folder .research/runs/<id>/ holds log.txt and, when it succeeded, metrics.json.`,
        decisions: [],
        next: "Analyze these results.",
      });
    });

    /** The code version the last review saw, and which older runs were judged equal to which code. */
    let reviewedCode = "";
    const equal = new Set<string>();
    const codeState = (key: string) =>
      step(key, { returns: CodeState }, run(() => lib.codeState(project)));

    /**
     * Repairs and additional experiments change the code while others have already run. This has
     * the change reviewed, and repeats the finished runs that the changed code makes wrong.
     */
    const settleCode = Effect.fn(function* (key: string, coder: any) {
      for (let round = 1; ; round++) {
        const base = `code/${key}/${round}`;
        let code: typeof CodeState.Type = yield* codeState(base);
        if (code.version !== reviewedCode) {
          yield* reviewed(
            base,
            "the code changes since the experiments began",
            coder,
            `the experiment code. It changed after its last review: compare the project with .research/code/${reviewedCode}/, which holds the code of that review`,
            [
              "Each change fixes what it claims to, and does not change what an experiment measures.",
              "No result is written by hand or taken from anywhere but the experiment itself.",
              "The change does not leak validation or test data, and treats every condition the same.",
              "The tests pass.",
            ],
          );
          code = yield* codeState(`${base}/reviewed`);
          reviewedCode = code.version;
        }
        const old = code.runs.filter(
          ({ id, version }) => version !== code.version && !equal.has(`${id} ${version} ${code.version}`),
        );
        if (old.length === 0) return;
        const compared = yield* agent(`${base}/compare`, {
          ...options,
          title: "Research: which results still hold",
          reviewOf: coder,
          reviewTurn: reviews++,
          brief: brief(
            `The experiment code changed after these runs had finished. Each line names a run and the folder with the code it used:\n${list(
              old.map(({ id, version }) => `${id}: .research/code/${version}/`),
            )}`,
            "Compare that code with the project as it is now. List in invalid the ids of the runs whose numbers the current code would change, or that can no longer be compared fairly with the others. The coordinator runs those again from the beginning, which costs time, so leave out runs that the change does not touch. Change no project file.",
          ),
          returns: Comparison,
        });
        const invalid = old.filter(({ id }) => compared.value.invalid.includes(id));
        for (const { id, version } of old) equal.add(`${id} ${version} ${code.version}`);
        const again = invalid.flatMap(({ id }) => ran.get(id) ?? []);
        const last = round === 3 && again.length > 0;
        yield* remember(`${base}/compare`, "Results after a code change", {
          summary: compared.value.summary,
          decisions: last
            ? again.map(({ id }) => `${id} still comes from older code. Report this as a limitation or leave it out.`)
            : again.map(({ id }) => `Run ${id} again, because the code changed after it.`),
          next: again.length > 0 && !last ? "Run these experiments again." : "Analyze these results.",
        });
        if (again.length === 0 || last) return;
        yield* batch(`${base}/again`, again, coder, true);
      }
    });
    const executeAll = Effect.fn(function* (
      key: string,
      experiments: ReadonlyArray<typeof Experiment.Type>,
      coder: any,
    ) {
      yield* batch(key, experiments, coder);
      yield* settleCode(key, coder);
    });

    // 1. Read and evaluate the plan.
    yield* tags(["research"]);
    yield* title(`Research: ${project.split(/[\\/]/).filter(Boolean).at(-1)}`);
    const inputs = yield* step(
      "intake",
      { returns: Schema.Struct({ project: Schema.String, documents: Problems, files: Schema.Number }) },
      run(async () => ({ project, ...(await lib.intake(project, compute)) })),
    );
    for (let round = 1; ; round++) {
      const problems = yield* step(
        `machine/${round}`,
        { returns: Problems },
        run(() => lib.probe(project, compute)),
      );
      if (problems.length === 0) break;
      yield* checkpoint(
        `machine/${round}/unusable`,
        "The remote machine cannot run experiments yet. Fix this, then try again.",
        ["Try again"],
        part("Problems", problems),
      );
    }
    const assess = yield* agent("assess", {
      ...options,
      title: "Research: plan evaluation",
      brief: brief(
        `Study the research plan and everything else in this folder, then evaluate the plan. The documents are:\n${list(inputs.documents)}`,
        `Write .research/assessment.md:
- the research question, hypotheses, and planned contribution
- whether the data exists here or can be downloaded; load a sample and check its columns, labels, and counts against the plan
- weaknesses in the design (do not run the planned experiments or a preview of them: the decision rules are not fixed yet), such as leakage, missing baselines, too few seeds, or an unsuitable metric
- related work that the plan misses. Use the Undermind MCP tools if you have them, otherwise web search. List only papers that you opened, with their DOI or arXiv id
- whether the plan fits the available compute. ${COMPUTE[compute.kind]}`,
        "title is a short name for this study, at most 10 words, in the language of the plan. If a paper title is already planned, use it.",
        "If the folder holds plans for more than one separate study and the instructions do not say which one to do, do not choose or combine them: set ready to false and name the studies in missing.",
        "Otherwise ready is false only when an input that nobody but the person can provide is missing. List each such input in missing, in English.",
        compute.kind === "colab"
          ? "Look whether you have the tool open_colab_browser_connection, without calling it. If you do not, ready is false too, and missing names the Colab MCP server, which the person adds in Settings > Tools."
          : "",
      ),
      returns: Assessment,
    });
    yield* remember("assess", "Plan evaluation", assess.value);
    let assessment = assess.value;
    if (assessment.ready) yield* title(assessment.title);
    for (let round = 1; !assessment.ready; round++) {
      yield* checkpoint(
        `inputs/${round}`,
        "Some data or information for this research is missing. Provide it, then continue.",
        ["Provided"],
        part("Still missing", assessment.missing),
      ).pipe(
        Effect.flatMap(({ reason }) =>
          agent(`assess/${round}`, {
            thread: assess.thread,
            timeout: options.timeout,
            brief: `The person says the missing inputs are now provided. Check the folder again and update .research/assessment.md.\n\nTheir note: ${reason || "(none)"}`,
            returns: Assessment,
          }),
        ),
        Effect.tap(({ value }) => {
          assessment = value;
          return remember(`assess/${round}`, `Plan evaluation, update ${round}`, value).pipe(
            Effect.andThen(value.ready ? title(value.title) : Effect.void),
          );
        }),
      );
    }

    // 2. Design the experiments, then let a person approve them.
    const design = yield* agent("design", {
      ...options,
      title: "Research: experiment design",
      brief: brief(
        "Turn the plan and .research/assessment.md into an experiment design. Write .research/plan.md: hypotheses, data splits, conditions, baselines, metrics, seeds, statistical tests, and the rule that decides each hypothesis. Fix these rules now, before any result exists. Keep what the person's plan specifies; list every deviation as a decision with its reason. Keep the number of seeds and conditions from the plan unless the plan cannot answer its question with them.",
        COMPUTE[compute.kind],
        "When the study proposes a method with several parts, include one experiment without each part that matters, so that the paper can say what each contributes. When it does not, leave this out.",
        `search is for a study that asks to find or improve a method, not for one that compares methods its plan already names. For such a study, set ideas to how many ideas to try (at most ${IDEAS}), goal to what a better method must achieve, baseline to the id of the pilot experiment it has to beat, metric to the dot-separated path of the deciding validation score in metrics.json, and higherIsBetter. Agents then propose and test one idea after another after the pilot, and the coordinator picks the best score. Otherwise set ideas to 0 and leave the texts empty. Never add a search that the plan or the person does not ask for.`,
        "Start with a small pilot that can show early whether the idea and the code work. The code does not exist yet, so choose the commands that the next agent will implement.",
        RULES,
      ),
      returns: Design,
    });
    yield* remember("design", "Experiment design", design.value);
    let plan: typeof Design.Type = yield* reviewed(
      "design",
      "the experiment design",
      design.thread,
      "the experiment design in .research/plan.md",
      [
        "It answers the research question in the original plan, and every deviation has a reason.",
        "No information from validation or test data can reach training or model selection.",
        "Comparisons are fair: the same data, tuning budget, and seeds for each condition.",
        "Metrics and tests fit the data, and the decision rules are fixed before any result.",
        "The experiments fit the available compute and time.",
        "A search for a better method is there only if the plan or the person asks for one, and it is decided on validation data.",
      ],
      Design,
      design.value,
    );
    for (let round = 1; checkpoints; round++) {
      const answer = yield* checkpoint(
        `approve-design/${round}`,
        "Approve the experiment design?",
        ["Approve", "Revise"],
        page(
          plan.summary,
          round === 1 ? part("Not settled with the reviewer", unsettled) : "",
          experimentsPart("Experiments", plan.experiments),
          plan.search.ideas > 0
            ? `**Search for a better method**\n\nUp to ${Math.min(plan.search.ideas, IDEAS)} ideas after the pilot, each with one experiment. Goal: ${plan.search.goal}`
            : "",
          "All decisions are in the shared memory, under Documents.",
        ),
      );
      if (answer.choice === "Approve") break;
      const revised = yield* agent(`design/revise/${round}`, {
        thread: design.thread,
        timeout: options.timeout,
        brief: `The person asks for changes to the design. Update .research/plan.md and submit the complete updated result.\n\n${answer.reason || "They gave no details; look again at the weakest part of the design."}`,
        returns: Design,
      });
      plan = revised.value;
      yield* remember(`design/revise/${round}`, `Experiment design, revision ${round}`, plan);
    }

    // 3. Implement, one part at a time, each reviewed before the next builds on it.
    let coder: any;
    for (const { key, stage, task, checks } of PARTS) {
      const built = yield* agent(`implement/${key}`, {
        ...(coder === undefined
          ? { ...options, title: "Research: implementation" }
          : { thread: coder, timeout: options.timeout }),
        brief:
          coder === undefined
            ? brief(
                "You will implement the experiments in .research/plan.md in three parts: the data, the methods, and the pipeline. Another agent reviews each part before you start the next. Reuse code that is already in this folder. Pin the dependency versions.",
                `In the end exactly these commands must work:\n${JSON.stringify(plan.experiments, null, 2)}`,
                plan.search.ideas > 0
                  ? `Other agents will then try ideas against ${plan.search.baseline}. Its metrics.json must hold the validation score as a number at ${plan.search.metric}.`
                  : "",
                RULES,
                COMPUTE[compute.kind],
                task,
              )
            : task,
        returns: Work,
      });
      coder = built.thread;
      yield* remember(`implement/${key}`, `Implementation: ${stage}`, built.value);
      yield* reviewed(`implement/${key}`, stage, coder, `${stage} code`, checks);
    }

    reviewedCode = (yield* codeState("code/implemented")).version;

    // 4. Pilot, then main experiments, then as many more as the evidence calls for.
    const { thread: analyst } = yield* agent("analyst", {
      ...options,
      title: "Research: analysis",
      brief: brief(
        "You will analyze this project's experiment results in the following turns. For now, read .research/plan.md and the experiment code so that you know what each metrics.json contains. Change nothing.",
      ),
      returns: Work,
    });
    const analyze = Effect.fn(function* (key: string, stage: string, instruction: string) {
      const result = yield* agent(key, {
        thread: analyst,
        timeout: options.timeout,
        brief: `${instruction}

Read .research/STATE.md for the state of each experiment, then the metrics.json files. Compute every aggregate, interval, and test with a script in analysis/ that writes .research/analysis/results.json; do not calculate in your head. Report failed experiments and results against the hypotheses as plainly as the others. Call whatever .research/plan.md did not fix in advance exploratory, in the analysis and in decisions.

Decide:
- proceed: go on with the planned main experiments
- add_experiments: a specific open question, or a gap in the evidence for the paper, needs more runs. List them with new ids and ready-to-run commands; implement any code they need
- finish: the evidence answers the research question, whether for or against the hypotheses, and carries a paper as well as it can
- drop: ids of planned main experiments that should not run after what you now know, with the reason in decisions. To change one, drop it and add its replacement under a new id. Usually empty
- ask_person: only a person can decide. Put the question in question, in English, in plain words and with the options and what each costs. The person answers in their own words, and you then decide again with their answer

${ENOUGH}

experiments is empty unless you add some. question is empty unless you ask.

${RULES}`,
        returns: Analysis,
      });
      yield* remember(key, stage, result.value);
      return yield* reviewed(
        key,
        stage,
        analyst,
        "the analysis of the results so far, and its decision about what to do next",
        [
          "The script reproduces .research/analysis/results.json from the metrics.json files.",
          "The conclusion follows the decision rules in .research/plan.md and does not overstate the evidence.",
          "Suspicious results, such as near-perfect scores or identical seeds, were investigated.",
          "The judgment in paper is right: as a critical reviewer of the later paper, would you accept its answer on this evidence? Name a gap that is missing there, and any supporting experiment that is feasible and would change what the paper can say.",
          "Additional experiments are needed, fair, and not a search for a favourable result. What the plan did not fix in advance is called exploratory.",
        ],
        Analysis,
        result.value,
      );
    });

    yield* executeAll(
      "pilot",
      plan.experiments.filter((experiment) => experiment.phase === "pilot"),
      coder,
    );

    /**
     * Has an agent propose and test one idea after another against the baseline. The program ranks
     * them by validation score, so no agent picks its own idea. Returns what the analyst must know.
     */
    const explore = Effect.fn(function* (search: typeof Design.Type["search"]) {
      const ideas: Array<{ id: string; hypothesis: string }> = [];
      const rank = (key: string) =>
        step(`explore/${key}`, { returns: Ranking }, run(() => lib.leaderboard(project, search, ideas)));
      let ranking = yield* rank("baseline");
      if (ranking.baseline === null) {
        const reason = `The search for a better method did not run: ${search.baseline} has no number at ${search.metric} in its metrics.json.`;
        yield* remember("explore", "Search for a better method", {
          summary: reason,
          decisions: [reason],
          next: "Analyze the pilot.",
        });
        return `\n\n${reason} Say so in your summary.`;
      }
      let scout: any;
      const rules = (id: string) =>
        `Propose the idea that is most likely to help now, implement it, and submit it as the only entry of experiments, with the id ${id}. The coordinator runs it and ranks it.

- Change one thing at a time, with a reason that can turn out wrong: put it in hypothesis, in one sentence.
- Do not repeat an idea, and learn from those that failed.
- Add the idea as a new option of the code. The baseline and earlier ideas must keep giving the same results.
- Its metrics.json must hold the validation score at ${search.metric}, computed exactly as for the baseline. It must not touch the test data.
- Submit no experiments when no idea is worth its cost any more, and say why.`;
      for (let round = 1; round <= Math.min(search.ideas, IDEAS); round++) {
        const id = `idea-${round}`;
        const idea = yield* agent(`explore/${round}`, {
          ...(scout === undefined
            ? { ...options, title: "Research: search for a better method" }
            : { thread: scout, timeout: options.timeout }),
          brief:
            scout === undefined
              ? brief(
                  `Search for a better method in this study. Goal: ${search.goal}\nIt has to beat the experiment ${search.baseline}, which scored ${ranking.baseline}. Read .research/plan.md, the code, and the results of the pilot. Look up how others solved this before you decide.`,
                  rules(id),
                  RULES,
                  COMPUTE[compute.kind],
                )
              : `The ideas so far:\n\n${ranking.table}\n\n${rules(id)}`,
          returns: Idea,
        });
        scout = idea.thread;
        const [experiment] = idea.value.experiments;
        if (experiment === undefined) break;
        ideas.push({ id, hypothesis: idea.value.hypothesis });
        // The program names it, so that two ideas never share a result.
        yield* batch(`explore/${round}/run`, [{ ...experiment, id, phase: "pilot" }], scout);
        ranking = yield* rank(`${round}/rank`);
      }
      // A reviewer looks at all the new code, and what its fixes make wrong runs again.
      if (ideas.length > 0) yield* settleCode("explore", scout);
      ranking = yield* rank("result");
      const found = ranking.best !== search.baseline;
      yield* remember("explore", "Search for a better method", {
        summary: `${ideas.length} ideas were tried.\n\n${ranking.table}`,
        decisions: [
          found
            ? `${ranking.best} has the best validation score, so it is the method this study continues with.`
            : `No idea beat ${search.baseline} on the validation data. The study reports that.`,
        ],
        next: "Analyze the pilot and the search.",
      });
      return `\n\nA search for a better method tried ${ideas.length} ideas, listed in .research/ideas.md. ${
        found
          ? `The coordinator picked ${ranking.best} by its validation score. That score is too good by selection, so only new runs can confirm it. Decide add_experiments with main experiments for ${ranking.best} and ${search.baseline} on the test data, with every seed of the plan, and for ${ranking.best} without each part that is new in it. Leave out those the plan already has.`
          : `None beat ${search.baseline}. That is a result: report it with every idea that was tried, and do not present one of them as an improvement.`
      }`;
    });

    const plannedMain = ({ drop }: typeof Analysis.Type) => {
      const main = plan.experiments.filter((experiment) => experiment.phase === "main");
      return {
        kept: main.filter(({ id }) => !drop.includes(id)),
        dropped: main.filter(({ id }) => drop.includes(id)),
      };
    };
    /** A person's answer to the analyst's question, for its next look at the results. */
    const answered = (question: string, reason: string) =>
      `\n\nYou asked the person: ${question}\nTheir answer: ${reason}\nFollow it. If it asks for more experiments, decide add_experiments and list them.`;
    let latest: typeof Analysis.Type;
    let note: string = plan.search.ideas > 0 ? yield* explore(plan.search) : "";
    for (let round = 1; ; round++) {
      const nth = round === 1 ? "" : `/${round}`;
      latest = yield* analyze(
        `analyze/pilot${nth}`,
        "the pilot analysis",
        `The pilot has ended. Check whether the pipeline works, whether the results are plausible, and whether the main experiments are worth their cost.${note}`,
      );
      note = "";
      const asks = latest.decision === "ask_person" && latest.question !== "";
      if (!checkpoints && !asks) break;
      const go = latest.decision === "finish" ? "Go to the final analysis" : "Run";
      const answer = yield* checkpoint(
        `approve-main${nth}`,
        asks
          ? "The pilot analysis needs your decision."
          : latest.decision === "finish"
            ? "The pilot already answers the research question. Go to the final analysis?"
            : "The pilot is done. Run the main experiments?",
        asks ? ["Answer", go] : [go],
        page(
          asks ? `**${latest.question}**` : "",
          latest.summary,
          paperPart(latest),
          part("Not settled with the reviewer", unsettled),
          experimentsPart("Additional experiments", latest.experiments),
          latest.decision === "finish"
            ? ""
            : page(
                experimentsPart("Main experiments", plannedMain(latest).kept),
                experimentsPart("Planned, but not run", plannedMain(latest).dropped),
              ),
          "All decisions are in the shared memory, under Documents.",
        ),
      );
      if (answer.choice === "Answer") {
        note = answered(latest.question, answer.reason);
        continue;
      }
      if (answer.reason) note = `\n\nThe person's note: ${answer.reason}`;
      break;
    }
    if (latest.decision !== "finish") {
      const planned = plannedMain(latest);
      if (planned.dropped.length > 0)
        yield* remember("main/dropped", "Main experiments not run", {
          summary: list(planned.dropped.map(({ id, purpose }) => `${id}: ${purpose}`)),
          decisions: planned.dropped.map(({ id }) => `${id} is not run, as the pilot analysis decided.`),
          next: "Run the other main experiments.",
        });
      yield* executeAll(
        "main",
        [
          ...latest.experiments,
          ...planned.kept,
        ],
        coder,
      );
      // Only experiments use up rounds; a question to the person does not.
      let left = maxRounds;
      for (let round = 1; ; round++) {
        latest = yield* analyze(
          `analyze/${round}`,
          `the analysis, round ${round}`,
          `Analyze all results so far. ${
            left <= 0
              ? "No more experiments are possible: decide finish, and leave the gaps in missing."
              : `At most ${left} more rounds of experiments are possible.`
          }${note}`,
        );
        note = "";
        if (left <= 0) break;
        if (latest.decision === "ask_person") {
          const question = latest.question || "How should this research continue?";
          const answer = yield* checkpoint(
            `decide/${round}`,
            "The analysis needs your decision.",
            [
              "Answer",
              ...(latest.experiments.length > 0 ? ["Run the additional experiments"] : []),
              "Finish the analysis",
            ],
            page(
              `**${question}**`,
              latest.summary,
              paperPart(latest),
              part("Not settled with the reviewer", unsettled),
              experimentsPart("Additional experiments", latest.experiments),
            ),
          );
          if (answer.choice === "Finish the analysis") break;
          if (answer.choice === "Answer") {
            note = answered(question, answer.reason);
            continue;
          }
          if (answer.reason) note = `\n\nThe person's note: ${answer.reason}`;
        }
        if (latest.experiments.length === 0) break;
        yield* executeAll(`extra/${round}`, latest.experiments, coder);
        left--;
      }
    }

    // 5. Final analysis. Another provider's model proposes what else the finished runs can tell.
    const proposed = yield* agent("further-analyses", {
      ...options,
      title: "Research: further analyses",
      reviewOf: analyst,
      reviewTurn: reviews++,
      brief: brief(
        `The experiments of this study are over. Propose up to ${ANALYSES} further analyses that would explain the results or test how far they hold, the most useful first. Read .research/plan.md, .research/STATE.md, .research/analysis/results.json, and which files the runs left.`,
        `- An analysis uses only files that exist in .research/runs/ and .research/analysis/. It trains nothing and runs no experiment again.
- Good ones look at where and why the methods fail: errors per class or group, agreement between methods, calibration, sensitivity to a threshold or seed, or examples that all methods get wrong.
- Leave out what .research/analysis/results.json already holds, and whatever would not change what the paper can say.
- files lists every file the analysis reads, as paths from the project folder. The coordinator drops an analysis when one is missing.
- Do not carry them out, and change no project file. Submit an empty list when nothing is worth it.`,
      ),
      returns: FurtherAnalyses,
    });
    const further = yield* step(
      "further-analyses/select",
      { returns: Selection },
      run(() => lib.feasible(project, proposed.value.analyses, ANALYSES)),
    );
    yield* remember("further-analyses", "Further analyses", {
      summary: page(
        proposed.value.summary,
        part("To carry out", further.accepted.map(({ question }) => question)),
        part("Not possible with the files there are, or too many", further.rejected.map(({ question }) => question)),
      ),
      decisions: proposed.value.decisions,
      next: "Write the final analysis.",
    });

    // Every number the paper may use is checked against a result file.
    const CLAIMS =
      'Write .research/analysis/claims.json: a JSON array with one entry for each number the paper will report: {"macro": letters only, "text": what it means, "value": the number as printed, "digits": decimals printed, "scale": 100 to print a fraction as a percentage, otherwise 1, "source": ".research/analysis/results.json" or ".research/runs/<id>/metrics.json", "path": dot-separated path to the number in that file}. The coordinator checks each value against its source and turns it into the LaTeX macro \\res<macro>.';
    const FIGURES =
      'Write .research/analysis/figures.json: a JSON array with one entry for each file in paper/figures/: {"file": "paper/figures/<name>.pdf", "script": the script that draws it, "sources": [the files in .research/runs/ or .research/analysis/ it reads], "diagram": true only for a drawing that shows no data}. A script reads its numbers from those files and holds none itself.';
    const final = yield* agent("final-analysis", {
      thread: analyst,
      timeout: options.timeout,
      brief: `Experiments are over. Write the final analysis to .research/analysis/final.md: the answer to each hypothesis with effect sizes and uncertainty, an error analysis, limitations, and threats to validity. Keep planned tests and exploratory findings apart. Create the figures with a script and save them as PDF in paper/figures/, sized for a paper column and readable in print. Then turn each into an image, look at it, and correct what is cut off, overlapping, or too small. A legend covers no data: put it beside or below the plot when there is no empty corner. Save the training curves and predictions of the runs as figures where they help to explain a result.${
        further.accepted.length === 0
          ? ""
          : `\n\nAnother agent proposed these further analyses. Carry them out from the files they name, with a script that adds its numbers to .research/analysis/results.json. Call them exploratory unless .research/plan.md planned them, and report what they show also when it speaks against the main result:\n${JSON.stringify(further.accepted, null, 2)}`
      }\n\n${CLAIMS}\n\n${FIGURES}`,
      returns: Work,
    });
    yield* remember("final-analysis", "Final analysis", final.value);

    /** Repeats a mechanical check, with `thread` fixing what it reports, until nothing is left. */
    const enforce = Effect.fn(function* (
      key: string,
      thread: any,
      check: () => ReadonlyArray<string> | Promise<ReadonlyArray<string>>,
      instruction: string,
    ) {
      for (let round = 1; ; round++) {
        const problems = yield* step(`${key}/check/${round}`, { returns: Problems }, run(check));
        if (problems.length === 0) return;
        if (round > 4) {
          const { choice } = yield* checkpoint(
            `${key}/unresolved/${round}`,
            "Automatic checks still find problems. Fix them by hand, then continue.",
            ["Fixed", "Continue as is"],
            part("Problems", problems),
          );
          if (choice === "Continue as is") return;
          continue;
        }
        yield* agent(`${key}/fix/${round}`, {
          thread,
          timeout: options.timeout,
          brief: `${instruction}\n\n${list(problems)}`,
          returns: Work,
        });
      }
    });
    const claims = (key: string, thread: any) =>
      enforce(
        key,
        thread,
        () => [...lib.checkClaims(project, metrics), ...lib.checkFigures(project)],
        `The coordinator could not confirm these numbers of .research/analysis/claims.json or these figures of .research/analysis/figures.json against their result files. Correct the entries. Never change a result file to match a claim.\n\n${FIGURES}`,
      );
    yield* claims("claims", analyst);
    const previewed = (key: string) => (round: number) =>
      step(`${key}/preview/${round}`, { returns: Schema.String }, run(() => lib.preview(project)));
    const analysis: typeof Work.Type = yield* reviewed(
      "final-analysis",
      "the final analysis",
      analyst,
      ".research/analysis/final.md, .research/analysis/claims.json, and the figures",
      [
        "Every conclusion is supported by results.json and follows the decision rules.",
        "Failed runs, negative results, and limitations are reported.",
        "An unexpected result was traced to its cause and is not a bug: look at the code and the predictions behind it.",
        "A method is called better only where its advantage is larger than the spread between seeds.",
        "The figures show the data honestly and match the numbers. Look at each one: .research/preview/ holds them as images. Nothing is cut off, overlapping, or too small to read, and no legend or label covers data.",
      ],
      Work,
      final.value,
      { polish: true, before: previewed("final-analysis") },
    );
    yield* claims("claims-reviewed", analyst);

    // 6. Read the literature.
    const literature = yield* agent("literature", {
      ...options,
      title: "Research: literature review",
      // It copies the exact data of many publications, which Gemini's filter can cut off. The writer builds on it.
      lead: true,
      brief: brief(
        `Review the literature for the paper of this study. Start from .research/assessment.md, .research/plan.md, .research/analysis/final.md, and any papers in this folder. Search with the Undermind MCP tools if you have them, otherwise with web search. Follow the references of the closest papers, and look for work that already did this or found the opposite.`,
        `Write .research/literature.md:
- the themes of the field, and for each paper you opened: its exact title, authors, year, DOI or arXiv id, what it found, its limits, and how it relates to this study
- the closest earlier work, and what this study adds to it
- the published source of every dataset, model, baseline, metric, and statistical test the study uses

Write paper/refs.bib with one entry for each of these papers: exact title, authors, year, and its DOI or arXiv id (eprint). List only papers that you opened. Do not write the paper itself.`,
      ),
      returns: Work,
    });
    yield* remember("literature", "Literature review", literature.value);
    yield* reviewed(
      "literature",
      "the literature review",
      literature.thread,
      ".research/literature.md and paper/refs.bib",
      [
        "The closest earlier work is there. Search for it yourself, and name what is missing.",
        "What it says about the papers that matter most is what those papers say; open them.",
        "Every dataset, model, baseline, metric, and test the study uses has its source.",
        "What this study adds is stated fairly against that work.",
      ],
      Work,
      literature.value,
      {
        polish: true,
        blocking:
          "when important related work is missing, a paper is described wrongly or does not exist, or the contribution is overstated",
      },
    );

    // 7. Decide what the paper says before anyone writes it: a paper answers one question, a report lists
    // what was done. A study from before this step, whose paper is written already, goes on without it.
    let story: typeof PaperPlan.Type | null = null;
    const unwritten = yield* step(
      "paper-plan/needed",
      { returns: Schema.Boolean },
      run(() => !lib.paperBegun(project)),
    );
    if (unwritten) {
      const planner = yield* agent("paper-plan", {
        ...options,
        title: "Research: paper plan",
        brief: brief(
          latest.paper === undefined
            ? PLAN_PAPER.goal
            : `${PLAN_PAPER.goal}\n\nAfter the last experiments the analysis saw this story: ${latest.paper.story} Consider it, but you need not choose it.${
                latest.paper.missing.length === 0 ? "" : ` These gaps remained. Choose a story that does not depend on them, or name them as its limits:\n${list(latest.paper.missing)}`
              }`,
          PLAN_PAPER.output,
          PLAN_PAPER.rules,
        ),
        returns: PaperPlan,
      });
      yield* remember("paper-plan", "Paper plan", planner.value);
      const settled: typeof PaperPlan.Type = yield* reviewed(
        "paper-plan",
        "the paper plan",
        planner.thread,
        "the plan of the paper in .research/paper-plan.md, as an experienced author in this field",
        [
          "The question matters to a reader outside this study, and the answer answers exactly that question.",
          "The answer and each finding follow from .research/analysis/final.md and results.json: check the numbers. Each limit is stated, exploratory findings are called so, and no result that speaks against the story is left out.",
          "The gap is real: compare it with .research/literature.md, and search for the closest work yourself.",
          "This is the most interesting story that the results fully support. If another is better, say which and why.",
          "It is a story and not a list of what was done: each finding leads to the next, and what does not serve the answer is left for the appendix.",
          "Each figure and table carries one finding, and no finding that needs one is without it.",
        ],
        PaperPlan,
        planner.value,
        {
          polish: true,
          blocking:
            "when the story claims more than the results show or hides one that speaks against it, when the gap is not real, when the plan reports the experiments instead of answering a question, or when the results clearly carry a better story",
        },
      );
      story = settled;
      for (let round = 1; checkpoints; round++) {
        const answer = yield* checkpoint(
          `approve-paper-plan/${round}`,
          "Approve the plan of the paper?",
          ["Approve", "Revise"],
          page(
            `**${story.title}**`,
            `**Question**\n\n${story.question}`,
            `**Why it matters**\n\n${story.whyItMatters}`,
            `**Gap**\n\n${story.gap}`,
            `**Main answer**\n\n${story.answer}`,
            part("Contributions", story.contributions),
            part("Findings", story.findings.map(({ finding, limit }) => `${finding}${limit ? ` *Limit: ${limit}*` : ""}`)),
            part("Figures and tables", story.exhibits.map(({ kind, shows }) => `${readable(kind)}: ${shows}`)),
            part("Other stories the results could carry", story.alternatives),
            round === 1 ? part("Not settled with the reviewer", unsettled) : "",
          ),
        );
        if (answer.choice === "Approve") break;
        const revised = yield* agent(`paper-plan/revise/${round}`, {
          thread: planner.thread,
          timeout: options.timeout,
          brief: `The person asks for changes to the plan of the paper. Update .research/paper-plan.md and submit the complete updated result. When they want something the results do not show, say so in your summary and plan the closest that they do show.\n\n${answer.reason}`,
          returns: PaperPlan,
        });
        story = revised.value;
        yield* remember(`paper-plan/revise/${round}`, `Paper plan, revision ${round}`, story);
      }
    }

    const writer = yield* agent("paper", {
      ...options,
      title: "Research: paper writing",
      writer: true,
      brief: brief(
        `Write the complete paper in ${language} as LaTeX in paper/main.tex. Save each section as soon as it is written. Use the template in this folder if there is one, otherwise the article class. It must compile with tectonic.${language === "English" ? "" : " Set up the language and its hyphenation. If it is not written in Latin letters, use fontspec and load a font of TeX Live that has them by its file name, such as FandolSong-Regular.otf (Chinese), HaranoAjiMincho-Regular.otf (Japanese), UnBatang.ttf (Korean), Amiri-Regular.ttf (Arabic), or LibertinusSerif-Regular.otf (Cyrillic, Greek)."}`,
        `${story === null ? "" : "Tell the story of .research/paper-plan.md: its question, answer, findings, and exhibits. It is settled; if the evidence contradicts it, say so in your summary.\n\n"}First write .research/outline.md: for each section its message, and for each paragraph its point and its evidence. Then work in this order: related work, method, results, discussion, limitations, conclusion, introduction, abstract. Take the facts from .research/analysis/final.md, .research/literature.md, .research/plan.md, .research/assessment.md, and the code.`,
        WRITING,
        `- Put \\input{numbers} in the preamble and print every result with its \\res macro from paper/numbers.tex. Do not type a result as digits. If a number is missing there, add its entry to .research/analysis/claims.json, in the form the others have, and use its macro: the coordinator checks the value against its source.
- paper/refs.bib already holds the papers of the literature review. Cite them by their keys and do not write the file again. If you need another, add only its entry: search with the Undermind MCP tools if you have them, otherwise with web search. Cite only papers that you or that review opened, and only for what they say. Give a new entry its exact title and its DOI or arXiv id (eprint).
- Report honestly, with deviations from the plan and failed runs in the appendix or the limitations. Claim no more than the evidence supports.
- Follow the page limit, number of references, and format that the original plan or template sets.
- Include the figures of paper/figures/ that carry a finding, at the width of a column or the page, each with a caption that says what it shows. Draw one that the plan of the paper asks for and that is not there yet, and list it: ${FIGURES} Draw a diagram of the method in LaTeX when it helps.
- Call findings that .research/plan.md did not fix in advance exploratory.
- After the references, add an appendix with what a reader needs to repeat the study: hyperparameters, seeds, software and hardware, results per seed, and analyses that did not fit. Leave it out only when the format forbids it, and never move evidence there that the main claim needs.
- Take the authors from the plan. If it names none, leave a visible placeholder. State in one sentence, where the format allows it, that AI agents carried out the study and wrote the draft.
- Compile the paper, turn its pages into images, and look at them before you submit.`,
      ),
      returns: Work,
    });
    yield* remember("paper", "Paper draft", writer.value);

    const built = Effect.fn(function* (key: string) {
      yield* claims(`${key}/claims`, writer.thread);
      yield* enforce(
        `${key}/citations`,
        writer.thread,
        async () => (await lib.checkCitations(project)).problems,
        "The coordinator checked paper/refs.bib against Crossref and arXiv and found these problems. Correct each entry from the real publication, or remove the citation and the statement that depends on it.",
      );
      yield* enforce(
        `${key}/compile`,
        writer.thread,
        async () => {
          // A claim added for a repair gets its macro here; without it the paper does not compile.
          const wrong = lib.checkClaims(project, metrics);
          if (wrong.length > 0) return wrong;
          const { pdf, log } = await lib.compilePaper(project);
          return pdf === null ? [log] : lib.codeInPaper(project);
        },
        "The coordinator compiled paper/main.tex with tectonic and looked for names from the code in its text. Fix what it found. Say in words what a file, variable, or setting is, in the normal font; do not just remove the font. What someone needs to repeat the study goes to one table in the appendix.",
      );
    });
    const reviewPaper = (key: string) =>
      reviewed(
        key,
        "the paper",
        writer.thread,
        "the paper in paper/main.tex, as a critical conference reviewer",
        [
          "Every claim is supported by .research/analysis/final.md or a citation; open the cited papers that matter most.",
          "It is a paper and not a report of the experiments: one question, one answer, and each part of the results opens with its finding. It tells the story of .research/paper-plan.md, when that is there. What does not serve the answer is in the appendix. Someone from a neighbouring field understands the abstract.",
          ".research/preview/outline.txt holds only the headings and the first sentence of each paragraph. Read it alone: it must form an argument. Where it is a list of facts or jumps, name the paragraphs to move, merge, or cut.",
          "Results use the \\res macros, and tables and text agree.",
          "Method and setup match the code and are complete enough to reproduce: compare every hyperparameter with it.",
          "The contribution, the limitations, and the negative results are stated honestly.",
          "Attack the main claim as its strongest critic would: a cause claimed from a correlation, a part called important without an experiment that leaves it out, a baseline with less tuning, a general claim from one dataset, or a novelty that a cited paper already has.",
          ".research/preview/lint.txt lists what a program noticed in the source, such as numbers typed by hand. Judge each line: a typed result is an error, a typed setting is not.",
          "Related work covers .research/literature.md and says how this study differs.",
          "It follows the page limit, number of references, and format that the original plan sets.",
          "Look at every page as an image: .research/preview/main-*.png. Figures and tables are readable, near their text, and inside the margins; .research/preview/layout.txt lists lines that are not. A placeholder for the authors is meant to be there when the plan names none.",
          "The text is clear, complete, and free of repetition. It reads as prose for people: no name of a file, variable, or setting in the text or in a figure.",
        ],
        Work,
        undefined,
        {
          polish: true,
          before: previewed(key),
          blocking: `${BLOCKING}. In a paper, a broken page limit or format, a broken layout, a missing section, unclear or repetitive text, and a text that lists what was done instead of answering its question block too`,
        },
      );
    /** What the council could not settle, and how it judged the paper, for the person. */
    let council: { readonly accepted: number; readonly of: number; readonly open: ReadonlyArray<string> } | null = null;
    /**
     * Three critics on other models judge the paper, test each other's criticism without knowing
     * whose it is, and look again after the writer answered what held.
     */
    const criticized = Effect.fn(function* (key: string) {
      yield* previewed(key)(1);
      const critics: Array<{ name: string; thread: any; accept: boolean; problems: ReadonlyArray<typeof Problem.Type> }> = [];
      for (const [name, side] of Object.entries(COUNCIL.critics)) {
        const critic = yield* agent(`${key}/critic/${name}`, {
          ...options,
          title: `Council: ${name}`,
          reviewOf: writer.thread,
          reviewTurn: reviews++,
          brief: brief(side, COUNCIL.rules),
          returns: Critique,
        });
        critics.push({ name, thread: critic.thread, accept: critic.value.accept, problems: critic.value.problems });
        yield* remember(`${key}/critic/${name}`, `Council on the paper: ${name}`, {
          summary: [critic.value.summary, ...critic.value.problems.map(({ severity, problem }) => `- ${severity}: ${problem}`)].join("\n"),
          decisions: [],
          next: "Hear the other critics.",
        });
      }
      const raised = critics
        .flatMap(({ name, problems }) => problems.map((problem) => ({ name, problem })))
        .map((entry, index) => ({ ...entry, id: index + 1 }));
      const votes = new Map<number, Array<{ stands: boolean; reason: string }>>();
      const late: Array<{ name: string; problem: typeof Problem.Type }> = [];
      for (const { name, thread } of critics) {
        const others = raised.filter((entry) => entry.name !== name);
        const heard = yield* agent(`${key}/answer/${name}`, {
          thread,
          timeout: options.timeout,
          brief: `${COUNCIL.answer}\n\n${JSON.stringify(others.map(({ id, problem }) => ({ id, ...problem })), null, 2)}`,
          returns: CrossExamination,
        });
        const said = new Map(heard.value.verdicts.map((verdict) => [verdict.id, verdict]));
        for (const { id, stands, reason } of said.values())
          if (others.some((entry) => entry.id === id)) votes.set(id, [...(votes.get(id) ?? []), { stands, reason }]);
        late.push(...heard.value.missed.map((problem) => ({ name, problem })));
      }
      // One that every other critic refutes is dropped. Where they disagree, the writer hears both.
      const against = (id: number) => (votes.get(id) ?? []).filter(({ stands }) => !stands);
      const held = raised.filter(({ id }) => against(id).length < critics.length - 1);
      const dropped = raised.filter((entry) => !held.includes(entry));
      const all = [
        ...held.map(({ id, problem }) => ({ ...problem, objections: against(id).map(({ reason }) => reason) })),
        ...late.map(({ problem }) => ({ ...problem, objections: [] })),
      ].sort((left, right) => left.severity.localeCompare(right.severity));
      yield* remember(`${key}/held`, "What holds of the council's criticism", {
        summary: all.map(({ severity, place, problem }) => `- ${severity}, ${place}: ${problem}`).join("\n") || "Nothing.",
        decisions: dropped.map(({ id, problem }) => `Dropped, because the other critics refuted it: ${problem.problem} (${against(id)[0]?.reason ?? ""})`),
        next: all.length > 0 ? "Answer the council." : "Continue after the council.",
      });
      if (all.length === 0) {
        council = { accepted: critics.filter(({ accept }) => accept).length, of: critics.length, open: [] };
        return;
      }
      for (let round = 1; round <= FIXES; round++) {
        const open: ReadonlyArray<string> = round === 1 ? [] : (council?.open ?? []);
        const fixed = yield* agent(`${key}/fix/${round}`, {
          thread: writer.thread,
          timeout: options.timeout,
          brief:
            round === 1
              ? `Three critics judged your paper on their own and then tested each other's criticism. This is what held. Repair each problem at its cause: when a figure misleads or its legend covers data, change its script and draw it again; when a claim is too strong, weaken the claim. objections are doubts of another critic about that problem: decide for yourself who is right. When you leave one as it is, say why in your summary, with evidence. Results still come only from their files. Look at every page again before you submit. Submit your complete updated result.\n\n${JSON.stringify(all, null, 2)}`
              : `The critics looked at the new version, and this is still open. Repair it, or state it plainly as a limitation when the study cannot repair it. Submit your complete updated result.\n\n${list(open)}`,
          returns: Work,
        });
        yield* remember(`${key}/fix/${round}`, `Paper, answer ${round} to the council`, fixed.value);
        yield* built(`${key}/built/${round}`);
        yield* previewed(key)(round + 1);
        const checks: Array<typeof Recheck.Type> = [];
        for (const { name, thread } of critics) {
          const own = all.filter((problem) => [...held, ...late].some((entry) => entry.name === name && entry.problem.problem === problem.problem));
          const again = yield* agent(`${key}/check/${name}/${round}`, {
            thread,
            timeout: options.timeout,
            brief: `The writer changed the paper. Look at the new version on your side of it, not at the writer's word: the source, and the pages in .research/preview/ as they are now. open holds what is still seriously wrong, also what the change broke, and is empty when nothing is. Do not repeat a matter of taste, and do not raise a new minor point.\n\nThe writer says:\n${fixed.value.summary}\n\nYour criticism that held:\n${list(own.map(({ place, problem }) => `${place}: ${problem}`)) || "None of yours did."}`,
            returns: Recheck,
          });
          checks.push(again.value);
        }
        council = {
          accepted: checks.filter(({ accept }) => accept).length,
          of: checks.length,
          open: checks.flatMap(({ open: left }) => left),
        };
        yield* remember(`${key}/check/${round}`, `Council on the paper, after answer ${round}`, {
          summary: page(...checks.map(({ summary }) => summary), part("Still open", council.open)),
          decisions: [`${council.accepted} of ${council.of} critics would accept the paper.`],
          next: council.open.length > 0 && round < FIXES ? "Answer what is still open." : "Continue after the council.",
        });
        if (council.open.length === 0) return;
      }
    });
    /** Whether the model for writing goes over the language last, whoever wrote the text. */
    let edited = false;
    /**
     * Has the paper reviewed and built, then compares it with the draft before the review. Nobody
     * else sees the last fix, and a fix can lose something that was right.
     */
    const improve = Effect.fn(function* (key: string, reviewedKey: string, withCouncil = false) {
      const keep = (when: string) =>
        step(`${key}/keep/${when}`, { returns: Schema.String }, run(() => lib.keepDraft(project)));
      const before = yield* keep("before");
      yield* reviewPaper(key);
      yield* built(reviewedKey);
      if (withCouncil) yield* criticized(`${key}/council`);
      if (edited) {
        const wording = yield* agent(`${key}/language`, {
          ...options,
          title: "Research: language of the paper",
          writer: true,
          brief: brief(`The paper is in ${language}. ${LANGUAGE}`),
          returns: Work,
        });
        yield* remember(`${key}/language`, "Paper, language", wording.value);
        yield* built(`${key}/worded`);
      }
      const after = yield* keep("after");
      if (after === before) return;
      const compared = yield* agent(`${key}/drafts`, {
        ...options,
        title: "Research: compare the drafts",
        reviewOf: writer.thread,
        reviewTurn: reviews++,
        brief: brief(
          `A paper was revised after a review. The draft before is in .research/drafts/${before}/, the one after in .research/drafts/${after}/. Compare them and list in lost what the revision made worse: a correct statement, result, limitation, citation, or explanation that is gone or is now wrong or less clear, and any claim that became stronger than its evidence in .research/analysis/final.md. Name the place in both drafts. A cut that a page limit or a better text calls for is no loss. lost is empty when the new draft is at least as good everywhere. Change no project file.`,
        ),
        returns: DraftComparison,
      });
      yield* remember(`${key}/drafts`, "Paper, before and after its review", {
        summary: page(compared.value.summary, part("Lost in the revision", compared.value.lost)),
        decisions: [],
        next: compared.value.lost.length > 0 ? "Bring back what the revision lost." : "Continue after the paper.",
      });
      if (compared.value.lost.length === 0) return;
      const restored = yield* agent(`${key}/restore`, {
        thread: writer.thread,
        timeout: options.timeout,
        brief: `Another agent compared your paper with the draft before the review, which is in .research/drafts/${before}/. The revision lost the following. Bring each back without undoing the fixes the review asked for, or explain in your summary why it should stay out. Submit your complete updated result.\n\n${list(compared.value.lost)}`,
        returns: Work,
      });
      yield* remember(`${key}/restore`, "Paper, after comparing the drafts", restored.value);
      yield* built(`${key}/restored`);
    });
    yield* built("paper/draft");
    // A study whose paper was reviewed before there was a council goes on without it.
    const judged = yield* step(
      "paper/council/needed",
      { returns: Schema.Boolean },
      run(() => !lib.remembered(project, "paper/review/1")),
    );
    // Like the council, this came later: a study past its first review goes on without it.
    edited = yield* step("paper/language/needed", { returns: Schema.Boolean }, run(() => judged));
    yield* improve("paper", "paper/reviewed", judged);
    const unchecked = (key: string) =>
      step(
        key,
        { returns: Problems },
        run(async () => (await lib.checkCitations(project)).unchecked),
      );

    for (let round = 1; checkpoints; round++) {
      const answer = yield* checkpoint(
        `approve-paper/${round}`,
        "Approve the paper draft?",
        ["Approve", "Revise"],
        page(
          story === null ? analysis.summary : `**${story.question}**\n\n${story.answer}`,
          council === null || round > 1
            ? ""
            : page(`**${council.accepted} of ${council.of} critics would accept the paper**`, part("Still open after the council", council.open)),
          part("Not settled with the reviewer", unsettled),
          part("Citations that could not be checked automatically", yield* unchecked(`unchecked-citations/${round}`)),
          "Paper: Paper tab, or `paper/main.pdf`",
        ),
      );
      if (answer.choice === "Approve") break;
      const revision = yield* agent(`paper/revise/${round}`, {
        thread: writer.thread,
        timeout: options.timeout,
        brief: `The person asks for changes to the paper. Results may come only from paper/numbers.tex; add a number that is missing there to .research/analysis/claims.json.\n\n${answer.reason || "They gave no details; improve the weakest section."}`,
        returns: Work,
      });
      yield* remember(`paper/revise/${round}`, `Paper, revision ${round}`, revision.value);
      yield* built(`paper/revised/${round}`);
      yield* improve(`paper/revised/${round}`, `paper/revised/${round}/reviewed`);
    }

    return {
      pdf: `${project}/paper/main.pdf`,
      summary: analysis.summary,
      uncheckedCitations: yield* unchecked("unchecked-citations"),
    };
  }),
);
