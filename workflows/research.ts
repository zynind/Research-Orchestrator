import * as lib from "./research/lib.ts";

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
const Design = Schema.Struct({ ...Report, experiments: Schema.Array(Experiment) });
const Review = Schema.Struct({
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
const Analysis = Schema.Struct({
  ...Report,
  decision: Schema.Literals(["proceed", "add_experiments", "finish", "ask_person"]),
  question: Schema.String,
  experiments: Schema.Array(Experiment),
});
const RunState = Schema.Struct({
  status: Schema.Literals(["running", "succeeded", "failed", "lost"]),
  detail: Schema.String,
});
const Problems = Schema.Array(Schema.String);

// ---------------------------------------------------------------- briefs

const common = (project: string) => `You are one of several agents working on the research project in the folder ${project}. A program coordinates you: it starts you for one stage, runs the experiments, and keeps the shared memory.

- Every path here is relative to that folder. It is all there is: do not look for the project anywhere else, and write nothing outside it.
- Read .research/STATE.md first, when it is there. It holds what is done, what was decided, and what comes next. The coordinator writes it from the summary, decisions and next step you submit, so do not edit it. Write them for an agent that has seen nothing else.
- .research/instructions.md, when it is there, holds what the person asks for. Read it again at the start of every turn. It overrides the plan, and a later entry overrides an earlier one.
- The person can write to you in this thread at any time. Follow what they say, and add anything that also concerns later work to .research/instructions.md as a new list item at the end, so that the next agents follow it too.
- .research/sources/ holds the input documents as Markdown. .research/environment.json describes this computer.
- Never invent data, results, or references. If something is missing, say so in your result.
- Keep the original input files unchanged.
- Do not start experiments that take longer than 10 minutes. The coordinator runs those.`;

const RULES = `Each experiment has an id (letters, digits, - and _), a phase (pilot or main), its purpose, one shell command that runs from the project folder, and maxHours, a hard time limit.

- The command must work unattended and use the environment the code sets up, such as "uv run python experiments/train.py --condition A --seed 1".
- It gets the folder RESEARCH_RUN_DIR and must write metrics.json there as its last action: plain JSON with every number the analysis needs. Without that file the experiment counts as failed.
- It must save checkpoints to RESEARCH_RUN_DIR/checkpoints and continue from them when it is started again.
- Split work so that one experiment takes at most a few hours. Prefer one experiment per condition and seed.`;

const list = (lines: ReadonlyArray<string>) => lines.map((line) => `- ${line}`).join("\n");
const reviewTask = (what: string, checks: ReadonlyArray<string>) =>
  [
    `Review another agent's work: ${what}`,
    `Check by reading the files and running quick commands, not by trusting its summary:\n${list(checks)}`,
    'Change no project file. An issue is "blocking" only when it would make a result wrong, unfair, or impossible to reproduce, or when a claim lacks evidence. Name the file and line as evidence. Approve when nothing is blocking.',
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
      "The tests pass.",
    ],
  },
] as const;

// ---------------------------------------------------------------- what a person reads before deciding

const part = (heading: string, lines: ReadonlyArray<string>) =>
  lines.length === 0 ? "" : `**${heading}**\n\n${list(lines)}`;
const experimentsPart = (heading: string, experiments: ReadonlyArray<typeof Experiment.Type>) => {
  const shown = experiments.slice(0, 8).map(({ id, purpose }) => `\`${id}\`: ${purpose}`);
  const hours = experiments.reduce((total, { maxHours }) => total + maxHours, 0);
  return part(`${heading}: ${experiments.length}, at most ${Number(hours.toFixed(1))} hours`, [
    ...shown,
    ...(experiments.length > shown.length ? [`and ${experiments.length - shown.length} more`] : []),
  ]).replace(/^.*: 0,.*$/, "");
};
const page = (...parts: ReadonlyArray<string>) => parts.filter(Boolean).join("\n\n");

const COMPUTE = {
  local: "Experiments run on this computer. Size them for .research/environment.json.",
  ssh: "Experiments run on a remote Linux machine over SSH. The coordinator copies this folder there, except .git, .venv and .research/runs, so commands must create their environment there. This computer is only for small checks.",
  colab: "Experiments run in Google Colab through the Colab MCP tools (open_colab_browser_connection and those it unlocks), one session at a time.",
} as const;

/** Waits between looks at a running experiment; the last one repeats. */
const POLLS = ["5 seconds", "15 seconds", "30 seconds", "1 minute", "2 minutes", "5 minutes", "10 minutes"];
const FIXES = 2;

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
    version: 5,
    payload: Schema.Struct({
      /** Absolute path of the project folder. It holds at least the research plan. */
      project: Schema.String,
      compute: Schema.optional(Compute),
      /** false: decide without asking at the three checkpoints. */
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
    ) {
      let latest = first;
      unsettled = [];
      for (let round = 1; ; round++) {
        const review = yield* agent(`${key}/review/${round}`, {
          ...options,
          title: `Review: ${stage} (${round})`,
          reviewOf: thread,
          reviewTurn: reviews++,
          brief: brief(reviewTask(what, checks)),
          returns: Review,
        });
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
        if (settled || round > FIXES) return latest;
        const fixed = yield* agent(`${key}/fix/${round}`, {
          thread,
          timeout: options.timeout,
          brief: `A reviewer found blocking issues in your work. Fix each one, or explain in your summary why it is not an issue. Submit your complete updated result.\n\n${JSON.stringify(blocking, null, 2)}`,
          returns,
        });
        latest = fixed.value;
        yield* remember(`${key}/fix/${round}`, `${stage}, fix ${round}`, fixed.value);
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

    /** Runs one experiment to its end; its code's author repairs it when it fails. */
    const execute = Effect.fn(function* (experiment: typeof Experiment.Type, coder: any) {
      const base = `run/${experiment.id}`;
      if (compute.kind === "colab") {
        yield* agent(`${base}/colab`, {
          ...options,
          title: `Colab experiment: ${experiment.id}`,
          quiet: "30 minutes",
          brief: brief(
            `Run this experiment in Google Colab with the Colab MCP tools, wait for it to finish, and copy its metrics.json and log to .research/runs/${experiment.id}/. Call open_colab_browser_connection first: it opens a notebook in the browser of this computer, where the person may have to sign in to Google. When it returns false, wait a minute and call it again, up to 10 times. If the Colab tools are not available to you, say so and submit without a metrics file.`,
            JSON.stringify(experiment, null, 2),
          ),
          returns: Work,
        });
        return yield* step(
          `${base}/result`,
          { returns: RunState },
          run(() => lib.outcome(project, experiment.id, 0)),
        );
      }
      let failures = 0;
      for (let attempt = 1; ; attempt++) {
        yield* step(
          `${base}/${attempt}/start`,
          { returns: Schema.Void, retry: { times: 2 } },
          run(() => lib.launch(project, compute, experiment, attempt)),
        );
        let state: typeof RunState.Type = { status: "running", detail: "" };
        for (let look = 1; state.status === "running"; look++) {
          yield* sleep(`${base}/${attempt}/wait/${look}`, POLLS[Math.min(look, POLLS.length) - 1]!);
          state = yield* step(
            `${base}/${attempt}/look/${look}`,
            { returns: RunState, retry: { times: 5, schedule: Schedule.exponential("2 seconds") } },
            run(() => lib.poll(project, compute, experiment.id)),
          );
        }
        if (state.status === "succeeded") return state;
        // A run lost to a restart continues from its checkpoint; that is no fault of its code.
        if (state.status === "lost" && attempt < 10) continue;
        failures++;
        if (failures > FIXES || attempt >= 10) return state;
        yield* agent(`${base}/${attempt}/repair`, {
          thread: coder,
          timeout: options.timeout,
          brief: `Experiment ${experiment.id} failed. Find the cause and fix the code so that the same command works. Do not change what the experiment measures. The coordinator starts it again.\n\nCommand: ${experiment.command}\nFull log: .research/runs/${experiment.id}/log.txt\n\n${state.detail}`,
          returns: Work,
        });
      }
    });

    const used = new Set<string>();
    const executeAll = Effect.fn(function* (
      key: string,
      experiments: ReadonlyArray<typeof Experiment.Type>,
      coder: any,
    ) {
      const lines: string[] = [];
      for (const experiment of experiments) {
        if (used.has(experiment.id)) {
          lines.push(`- ${experiment.id}: not run again, because an experiment with this id already ran`);
          continue;
        }
        used.add(experiment.id);
        const state = yield* within(
          `research-${compute.kind}`,
          { limit: 1 },
          execute(experiment, coder),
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

    // 1. Read and evaluate the plan.
    yield* tags(["research"]);
    yield* title(`Research: ${project.split(/[\\/]/).filter(Boolean).at(-1)}`);
    const inputs = yield* step(
      "intake",
      { returns: Schema.Struct({ project: Schema.String, documents: Problems, files: Schema.Number }) },
      run(async () => ({ project, ...(await lib.intake(project)) })),
    );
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
          "Full design: `.research/plan.md`. All decisions: Memory tab.",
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

Read .research/STATE.md for the state of each experiment, then the metrics.json files. Compute every aggregate, interval, and test with a script in analysis/ that writes .research/analysis/results.json; do not calculate in your head. Report failed experiments and results against the hypotheses as plainly as the others.

Decide:
- proceed: go on with the planned main experiments
- add_experiments: a specific open question needs more runs. List them with new ids and ready-to-run commands; implement any code they need
- finish: the evidence answers the research question, whether for or against the hypotheses
- ask_person: only a person can decide. Put the question in question, in English, in plain words and with the options and what each costs. The person answers in their own words, and you then decide again with their answer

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
          "Additional experiments are needed, fair, and not a search for a favourable result.",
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
    /** A person's answer to the analyst's question, for its next look at the results. */
    const answered = (question: string, reason: string) =>
      `\n\nYou asked the person: ${question}\nTheir answer: ${reason}\nFollow it. If it asks for more experiments, decide add_experiments and list them.`;
    let latest: typeof Analysis.Type;
    let note = "";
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
          part("Not settled with the reviewer", unsettled),
          experimentsPart("Additional experiments", latest.experiments),
          latest.decision === "finish"
            ? ""
            : experimentsPart(
                "Main experiments",
                plan.experiments.filter((experiment) => experiment.phase === "main"),
              ),
          "All decisions: Memory tab.",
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
      yield* executeAll(
        "main",
        [
          ...latest.experiments,
          ...plan.experiments.filter((experiment) => experiment.phase === "main"),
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
              ? "No more experiments are possible: decide finish."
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

    // 5. Final analysis. Every number the paper may use is checked against a result file.
    const CLAIMS =
      'Write .research/analysis/claims.json: a JSON array with one entry for each number the paper will report: {"macro": letters only, "text": what it means, "value": the number as printed, "digits": decimals printed, "scale": 100 to print a fraction as a percentage, otherwise 1, "source": result file relative to the project folder, "path": dot-separated path to the number in that file}. The coordinator checks each value against its source and turns it into the LaTeX macro \\res<macro>.';
    const final = yield* agent("final-analysis", {
      thread: analyst,
      timeout: options.timeout,
      brief: `Experiments are over. Write the final analysis to .research/analysis/final.md: the answer to each hypothesis with effect sizes and uncertainty, an error analysis, limitations, and threats to validity. Create the figures with a script and save them as PDF in paper/figures/.\n\n${CLAIMS}`,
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
        () => lib.checkClaims(project),
        "The coordinator could not confirm these entries of .research/analysis/claims.json against their result files. Correct the entries. Never change a result file to match a claim.",
      );
    yield* claims("claims", analyst);
    yield* reviewed(
      "final-analysis",
      "the final analysis",
      analyst,
      ".research/analysis/final.md, .research/analysis/claims.json, and the figures",
      [
        "Every conclusion is supported by results.json and follows the decision rules.",
        "Failed runs, negative results, and limitations are reported.",
        "The figures show the data honestly and match the numbers.",
      ],
    );
    yield* claims("claims-reviewed", analyst);

    // 6. Write the paper, from related work to a compiled PDF.
    const writer = yield* agent("paper", {
      ...options,
      title: "Research: paper writing",
      brief: brief(
        `Write the complete paper in ${language} as LaTeX: paper/main.tex and paper/refs.bib. Use the template in this folder if there is one, otherwise the article class. It must compile with tectonic.`,
        `Work in this order: outline with the evidence for each section, related work, method, experiments, results, discussion, limitations, conclusion, introduction, abstract. Base it on .research/plan.md, .research/analysis/final.md, .research/assessment.md, and the code.`,
        `- Put \\input{numbers} in the preamble and print every result with its \\res macro from paper/numbers.tex. Do not type a result as digits. If a number is missing there, leave it out and say so in your summary.
- Search the literature with the Undermind MCP tools if you have them, otherwise with web search. Cite only papers that you opened, and only for what they say. Give each entry in refs.bib its exact title and its DOI or arXiv id (eprint).
- Describe what was done, including deviations from the plan and failed runs. Claim no more than the evidence supports.
- Follow the page limit, number of references, and format that the original plan or template sets.
- Write plain, specific prose.`,
      ),
      returns: Work,
    });
    yield* remember("paper", "Paper draft", writer.value);

    const built = Effect.fn(function* (key: string) {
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
          const { pdf, log } = await lib.compilePaper(project);
          return pdf === null ? [log] : [];
        },
        "paper/main.tex does not compile cleanly with tectonic. Fix it.",
      );
    });
    yield* built("paper/draft");
    yield* reviewed(
      "paper",
      "the paper",
      writer.thread,
      "the paper in paper/main.tex, as a critical conference reviewer",
      [
        "Every claim is supported by .research/analysis/final.md or a citation; open the cited papers that matter most.",
        "Results use the \\res macros, and tables and text agree.",
        "Method and setup match the code and are complete enough to reproduce.",
        "The contribution, the limitations, and the negative results are stated honestly.",
        "It follows the page limit, number of references, and format that the original plan sets.",
        "The rendered paper/main.pdf has no layout errors: read its text, not only the LaTeX source.",
        "The text is clear, complete, and free of repetition.",
      ],
    );
    yield* built("paper/reviewed");

    for (let round = 1; checkpoints; round++) {
      const answer = yield* checkpoint(
        `approve-paper/${round}`,
        "Approve the paper draft?",
        ["Approve", "Revise"],
        page(
          final.value.summary,
          round === 1 ? part("Not settled with the reviewer", unsettled) : "",
          "Paper: Paper tab, or `paper/main.pdf`",
        ),
      );
      if (answer.choice === "Approve") break;
      const revision = yield* agent(`paper/revise/${round}`, {
        thread: writer.thread,
        timeout: options.timeout,
        brief: `The person asks for changes to the paper. Results may come only from paper/numbers.tex.\n\n${answer.reason || "They gave no details; improve the weakest section."}`,
        returns: Work,
      });
      yield* remember(`paper/revise/${round}`, `Paper, revision ${round}`, revision.value);
      yield* built(`paper/revised/${round}`);
    }

    const unchecked = yield* step(
      "unchecked-citations",
      { returns: Problems },
      run(async () => (await lib.checkCitations(project)).unchecked),
    );
    return {
      pdf: `${project}/paper/main.pdf`,
      summary: final.value.summary,
      uncheckedCitations: unchecked,
    };
  }),
);
