import { describe, expect, it } from "vite-plus/test";

import {
  agentsReady,
  agentToFollow,
  agentWork,
  arrangeRuns,
  browsePath,
  chatsOf,
  commandParts,
  dropRun,
  experimentInText,
  experimentName,
  folderAbove,
  folderKey,
  isNewerRelease,
  isUnread,
  modelLabel,
  paperTitle,
  metricNumbers,
  readableName,
  researchActivity,
  researchAgents,
  researchDocuments,
  researchExperiments,
  researchFolder,
  researchNews,
  researchStages,
  researchTeams,
  stageOfStep,
  stagesReached,
  addedWork,
  settleTasks,
  studyTasks,
  studyTitle,
  withInstruction,
  withTasks,
  workAtHand,
} from "./research.logic";
import { orchestrate } from "./orchestrate";

const step = (name: string, result: unknown = null, at = "2026-01-01T00:00:00.000Z") => ({
  name,
  result: result as never,
  startedAt: at,
  endedAt: at,
});
const states = (status: "waiting" | "completed", names: ReadonlyArray<string>) =>
  researchStages(
    { status },
    names.map((name) => ({ name })),
  ).map(({ state }) => state);

describe("researchStages", () => {
  it("marks the furthest stage a step reached as current", () => {
    expect(states("waiting", [])).toEqual(["current", "ahead", "ahead", "ahead", "ahead"]);
    expect(states("waiting", ["intake", "assess", "memory/assess", "approve-design/1"])).toEqual([
      "done",
      "current",
      "ahead",
      "ahead",
      "ahead",
    ]);
    expect(states("waiting", ["design", "run/pilot/1/start", "memory/final-analysis"])[3]).toBe(
      "current",
    );
  });

  it("marks every stage of a completed run done", () => {
    expect(new Set(states("completed", ["paper"]))).toEqual(new Set(["done"]));
  });
});

it("keeps every step in the furthest stage reached so far", () => {
  const names = ["intake", "assess", "design", "analyst", "claims", "run/a/1/start", "paper", "x"];
  expect([...stagesReached(names.map((name) => ({ name }))).values()]).toEqual([
    "plan",
    "plan",
    "design",
    "experiments",
    "analysis",
    "analysis",
    "paper",
    "paper",
  ]);
});

describe("researchFolder", () => {
  it("reads the first step, or the paper of an older run", () => {
    expect(researchFolder({ result: null }, [step("intake", { project: "D:\\a" })])).toBe("D:\\a");
    expect(researchFolder({ result: { pdf: "D:/a/paper/main.pdf" } }, [])).toBe("D:/a");
    expect(researchFolder({ result: null }, [step("intake")])).toBeNull();
  });
});

describe("researchExperiments", () => {
  it("follows each planned experiment through its attempts", () => {
    const planned = {
      experiments: [
        { id: "a", purpose: "A" },
        { id: "b", purpose: "B" },
        { id: "c", purpose: "C" },
      ],
    };
    const list = researchExperiments([
      step("design", planned),
      step("run/a/1/start"),
      step("run/a/1/look/1", { status: "running" }),
      step("run/a/1/look/2", { status: "succeeded" }),
      step("run/b/1/start"),
      step("run/b/1/look/1", { status: "failed" }),
      step("run/b/1/repair"),
      step("run/b/2/start"),
      step(
        "analyze/pilot",
        '{"summary":"x","experiments":[{"id":"a","purpose":"A again","maxHours":1},{"id":"d","pur…',
      ),
      step("paper", "Not data."),
    ]);
    expect(list.map(({ id, purpose, state }) => [id, purpose, state])).toEqual([
      ["a", "A again", "succeeded"],
      ["b", "B", "running"],
      ["c", "C", "planned"],
    ]);
    expect(list[1]?.endedAt).toBeNull();
  });
});

describe("folder paths", () => {
  it("steps up to the drive or root and no further", () => {
    expect(folderAbove("D:\\a\\b")).toBe("D:\\a");
    expect(folderAbove("D:\\a")).toBe("D:\\");
    expect(folderAbove("D:\\")).toBeNull();
    expect(folderAbove("/home")).toBe("/");
    expect(folderAbove("/")).toBeNull();
  });

  it("asks for what is inside a folder", () => {
    expect(["~", "D:\\a", "D:\\", "/home"].map(browsePath)).toEqual([
      "~",
      "D:\\a\\",
      "D:\\",
      "/home/",
    ]);
  });
});

it("adds an instruction after the earlier ones", () => {
  expect(withInstruction("", "One\nmore ")).toBe("- One\n  more\n");
  expect(withInstruction("- One\n", "Two")).toBe("- One\n- Two\n");
});

describe("agents", () => {
  const agent = (name: string, threadId: string, status: "running" | "completed") => ({
    name,
    threadId,
    status,
    kind: "agent" as const,
    environmentId: null,
  });
  const steps = [
    agent("design", "t1", "completed"),
    agent("design/review/1", "t2", "completed"),
    agent("design/fix/1", "t1", "running"),
  ];

  it("lists each thread once, under what it was started for", () => {
    expect(
      researchAgents(steps).map(({ role, review, working }) => [role, review, working]),
    ).toEqual([
      ["design", false, true],
      ["design", true, false],
    ]);
  });

  it("follows the agent at work, else the last one", () => {
    expect(agentToFollow(steps)).toBe("t1");
    expect(agentToFollow(steps.slice(0, 2))).toBe("t2");
    expect(agentToFollow([])).toBeNull();
  });
});

describe("researchTeams", () => {
  const agent = (name: string, threadId: string) => ({
    name,
    threadId,
    kind: "agent" as const,
    status: "completed" as const,
    environmentId: null,
  });

  it("puts each reviewer under the agent whose work it judges", () => {
    const steps = [
      agent("assess", "plan"),
      agent("design", "designer"),
      agent("design/review/1", "r1"),
      agent("design/fix/1", "designer"),
      agent("design/review/2", "r2"),
      agent("implement/data", "coder"),
      agent("implement/data/review/1", "r3"),
      agent("analyst", "analyst"),
      agent("implement/methods", "coder"),
      agent("implement/methods/review/1", "r4"),
      agent("code/pilot/1/review/1", "r5"),
      agent("code/pilot/1/compare", "c1"),
      agent("analyze/pilot", "analyst"),
      agent("analyze/pilot/review/1", "r6"),
      agent("further-analyses", "further"),
      agent("final-analysis", "analyst"),
      agent("final-analysis/review/1", "r7"),
      agent("literature", "library"),
      agent("literature/review/1", "r8"),
      agent("paper", "writer"),
      agent("paper/review/1", "r9"),
      agent("paper/drafts", "c2"),
      agent("paper/council/critic/visuals", "k1"),
      agent("paper/council/answer/visuals", "k1"),
      agent("paper/council/fix/1", "writer"),
      agent("paper/revised/1/review/1", "r10"),
    ];
    expect(
      researchTeams(steps).map(({ stage, lead, helpers }) => [
        stage,
        lead.threadId,
        helpers.map(({ threadId }) => threadId).join(" "),
      ]),
    ).toEqual([
      ["plan", "plan", ""],
      ["design", "designer", "r1 r2"],
      ["experiments", "coder", "r3 r4 r5 c1"],
      ["analysis", "analyst", "r6 r7"],
      ["analysis", "further", ""],
      ["paper", "library", "r8"],
      ["paper", "writer", "r9 c2 k1 r10"],
    ]);
  });

  it("tells the Orchestrator what the person wants first", () => {
    const study = { folder: "D:/study", runId: "run-1", threadId: "me" };
    expect(orchestrate(" Is it done? ", study)).toMatch(
      /^Is it done\?\n\n---\n.*D:\/study.*run-1.*me/s,
    );
  });

  it("reads the tasks of the Orchestrator and leaves out what is not one", () => {
    const task = {
      id: "task-1",
      stage: "literature",
      title: "Add a paper",
      by: "agent",
      threadId: "t",
    };
    const file = [{ ...task, startedAt: "2026-01-01", endedAt: null }, { ...task, stage: "x" }, 1];
    expect(studyTasks(JSON.stringify(file))).toEqual([
      {
        id: "task-1",
        lead: "literature",
        stage: "paper",
        title: "Add a paper",
        by: "agent",
        threadId: "t",
        startedAt: "2026-01-01",
        endedAt: null,
        failed: false,
      },
    ]);
    expect(studyTasks("{")).toEqual([]);
  });

  it("ends an experiment with the study that was cancelled", () => {
    const start = step("run/a/1/start");
    const end = "2026-01-05T00:00:00Z";
    expect(researchExperiments([start])[0]).toMatchObject({ state: "running", endedAt: null });
    expect(researchExperiments([start], end)[0]).toMatchObject({ state: "stopped", endedAt: end });
  });

  it("shows added work until it ends or its agent stops", () => {
    const entry = { id: "task-1", stage: "paper", title: "Edit", by: "agent", threadId: "t" };
    const tasks = studyTasks(
      JSON.stringify([
        { ...entry, startedAt: "2026-01-02T00:00:00Z", endedAt: null },
        { ...entry, by: "workflow", startedAt: "2026-01-03T00:00:00Z", endedAt: null },
      ]),
    );
    expect(addedWork(tasks)?.title).toBe("Edit");
    expect(addedWork(settleTasks(tasks, () => null))?.title).toBe("Edit");
    // What it did before it got this task does not end it.
    expect(addedWork(settleTasks(tasks, () => "2026-01-01T00:00:00Z"))?.title).toBe("Edit");
    expect(addedWork(settleTasks(tasks, () => "2026-01-02T01:00:00Z"))).toBeNull();
  });

  it("keeps the chat from before there could be several", () => {
    expect(chatsOf(undefined)).toEqual([]);
    expect(chatsOf({ askThread: "old" })).toEqual(["old"]);
    expect(chatsOf({ askThread: "old", chats: ["b", "a"] })).toEqual(["b", "a"]);
  });
});

describe("the list", () => {
  const run = (runId: string, endedAt: string | null = "2026-01-02T00:00:00.000Z") => ({
    run: { runId, endedAt, updatedAt: "2026-01-02T00:00:00.000Z", status: "completed" as const },
  });
  const now = Date.parse("2026-01-03T00:00:00.000Z");

  it("puts each run in one section, and a snooze that passed puts it back", () => {
    const sections = arrangeRuns(
      ["plain", "pinned", "settled", "asleep", "awake", "gone"].map((id) => run(id)),
      {
        pinned: { pinned: true },
        settled: { settled: true },
        asleep: { pinned: true, snoozedUntil: "2026-01-04T00:00:00.000Z" },
        awake: { snoozedUntil: "2026-01-02T00:00:00.000Z" },
        gone: { removed: true },
      },
      now,
    );
    const ids = (nodes: ReadonlyArray<ReturnType<typeof run>>) =>
      nodes.map((node) => node.run.runId);
    expect(ids(sections.pinned)).toEqual(["pinned"]);
    expect(ids(sections.active)).toEqual(["plain", "awake"]);
    expect(ids(sections.snoozed)).toEqual(["asleep"]);
    expect(ids(sections.settled)).toEqual(["settled"]);
  });

  it("keeps the order a person dragged them into", () => {
    const nodes = ["a", "b", "c", "p"].map((id) => run(id));
    let entries: Parameters<typeof dropRun>[1] = { a: { title: "A" }, p: { pinned: true } };
    const listed = () => {
      const { pinned, active } = arrangeRuns(nodes, entries, now);
      const ids = (group: typeof nodes) => group.map((node) => node.run.runId);
      return { pinned: ids(pinned), active: ids(active) };
    };
    const drop = (moved: string, over: string) => {
      entries = { ...entries, ...dropRun(listed(), entries, moved, over) };
      return listed();
    };
    expect(drop("c", "a")).toEqual({ pinned: ["p"], active: ["c", "a", "b"] });
    expect(drop("c", "b")).toEqual({ pinned: ["p"], active: ["a", "b", "c"] });
    expect(drop("b", "p")).toEqual({ pinned: ["b", "p"], active: ["a", "c"] });
    expect(drop("b", "a")).toEqual({ pinned: ["p"], active: ["a", "b", "c"] });
    expect(entries.a?.title).toBe("A");
    expect(entries.b?.pinned).toBeUndefined();
    expect(dropRun(listed(), entries, "a", "a")).toEqual({});
    nodes.unshift(run("new"));
    expect(listed().active).toEqual(["new", "a", "b", "c"]);
  });

  it("is unread after it ended or asked, until opened", () => {
    expect(isUnread(run("a").run, undefined, false)).toBe(true);
    expect(isUnread(run("a").run, { seenAt: "2026-01-02T01:00:00.000Z" }, false)).toBe(false);
    expect(isUnread(run("a").run, { seenAt: "" }, false)).toBe(true);
    const going = { ...run("a", null).run, status: "running" as const };
    expect(isUnread(going, undefined, false)).toBe(false);
    expect(isUnread(going, undefined, true)).toBe(true);
  });
});

describe("titles", () => {
  it("reads the paper's own title as plain text", () => {
    expect(
      paperTitle(
        "\\title[Short]{Scaling \\textbf{digits}\\\\ at 5\\%\\thanks{Funded}}\n\\author{A}",
      ),
    ).toBe("Scaling digits at 5%");
    expect(paperTitle("\\documentclass{article}")).toBeNull();
  });

  it("reads the study's title whole or cut short", () => {
    expect(studyTitle([{ name: "assess", result: { title: "A study" } }])).toBe("A study");
    expect(
      studyTitle([{ name: "assess", result: '{"title":"A \\"b\\" study","summary":"cut' }]),
    ).toBe('A "b" study');
    expect(studyTitle([{ name: "intake", result: null }])).toBeNull();
  });
});

describe("workAtHand", () => {
  const progress = (name: string) => ({
    done: 1,
    failed: 0,
    step: { name, kind: "agent", status: "running", startedAt: "2026-01-01T03:00:00.000Z" },
  });

  it("is the experiment since its start while the run sleeps between two looks", () => {
    const run = {
      detail: "sleep run/pilot/1/wait/2",
      progress: progress("run/pilot/1/wait/2"),
    };
    const steps = [step("run/pilot/1/start"), step("run/pilot/1/look/1", { status: "running" })];
    expect(workAtHand(run, steps, false)).toEqual({
      role: "run/pilot",
      review: false,
      since: "2026-01-01T00:00:00.000Z",
    });
  });

  it("is the step while an agent works, and nothing while a person is asked", () => {
    const run = { detail: "agent design/review/2", progress: progress("design/review/2") };
    expect(workAtHand(run, [], true)).toEqual({
      role: "design",
      review: true,
      since: "2026-01-01T03:00:00.000Z",
    });
    expect(workAtHand({ ...run, detail: "ask approve-design/1" }, [], false)).toBeNull();
  });
});

describe("names from the agents' code", () => {
  it("reads as words, and keeps what already does", () => {
    expect(experimentName("pilot_prep")).toBe("Pilot prep");
    expect(experimentInText("pilot_prep")).toBe("pilot prep");
    expect(experimentName("main-tfidf-seed-1")).toBe("Main TFIDF seed 1");
    expect(readableName("val.macro_f1")).toBe("Val · macro F1");
    expect(readableName("Accuracy at lr 1e-5, 0.5 dropout")).toBe(
      "Accuracy at lr 1e-5, 0.5 dropout",
    );
  });
});

describe("isNewerRelease", () => {
  it("compares the date, then the number of that day", () => {
    expect(isNewerRelease("2026-12-31.10", "2026-12-31.9")).toBe(true);
    expect(isNewerRelease("2026-12-31.2", "2026-12-31")).toBe(true);
    expect(isNewerRelease("2027-01-01", "2026-12-31.9")).toBe(true);
    expect(isNewerRelease("2026-12-31", "2026-12-31")).toBe(false);
    expect(isNewerRelease("2026-12-30.4", "2026-12-31")).toBe(false);
    expect(isNewerRelease("nightly", "2026-12-31")).toBe(false);
  });
});

describe("folderKey", () => {
  it("treats spellings of one Windows folder alike and leaves POSIX paths as they are", () => {
    expect(folderKey("D:/Study/A")).toBe(folderKey("d:\\study\\a"));
    expect(folderKey("/home/A")).toBe("/home/A");
  });
});

describe("modelLabel", () => {
  const providers = [
    { instanceId: "g" as never, models: [{ slug: "gemini-x", name: "Gemini X" }] },
  ];
  it("uses the provider's name, else one made from the slug", () => {
    expect(modelLabel({ instanceId: "g" as never, model: "gemini-x" }, providers)).toBe("Gemini X");
    expect(modelLabel({ instanceId: "c" as never, model: "claude-opus-5-6" }, providers)).toBe(
      "Claude Opus 5.6",
    );
  });
});

describe("researchActivity", () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 8, minutes)).toISOString();
  const entry = (
    name: string,
    from: number,
    until: number | null,
    extra: Record<string, unknown> = {},
  ) =>
    ({
      name,
      kind: "step",
      status: until === null ? "running" : "completed",
      attempts: 1,
      detail: null,
      threadId: null,
      environmentId: null,
      result: null,
      said: null,
      startedAt: at(from),
      endedAt: until === null ? null : at(until),
      ...extra,
    }) as never;
  const turn = (instanceId: string, from: number, until: number | null, extra = {}) => ({
    threadId: "t",
    instanceId,
    model: "m",
    startedAt: at(from),
    endedAt: until === null ? null : at(until),
    limited: false,
    tookOver: false,
    resumesAt: null,
    ...extra,
  });
  const told = (rows: ReturnType<typeof researchActivity>) =>
    rows.map(({ at: when, by, work }) => [
      when.slice(11, 16),
      typeof by === "string" ? by : by.instanceId,
      work.type,
    ]);

  it("shows the limit and who took over within one step", () => {
    const rows = researchActivity(
      [
        entry("intake", 0, 1),
        entry("assess", 1, 30, { kind: "agent", threadId: "t" }),
        entry("memory/assess", 30, 30),
        entry("approve-design/1", 31, 40, { kind: "ask", result: { choice: "Approve" } }),
        entry("design/revise/1", 41, null, { kind: "agent", threadId: "t" }),
      ],
      [
        turn("claude", 1, 20, { limited: true }),
        turn("codex", 21, 30, { tookOver: true }),
        turn("codex", 41, null),
      ],
    );
    expect(told(rows)).toEqual([
      ["08:00", "coordinator", "read"],
      ["08:01", "claude", "agent"],
      ["08:20", "claude", "limit"],
      ["08:21", "codex", "tookOver"],
      ["08:31", "coordinator", "ask"],
      ["08:40", "person", "answer"],
      ["08:41", "codex", "agent"],
    ]);
    expect(rows.at(-1)?.endedAt).toBeNull();
    expect(new Set(rows.map(({ key }) => key)).size).toBe(rows.length);
  });

  it("says when a provider reviewed its own work", () => {
    const agent = (name: string, from: number, until: number, threadId: string) =>
      entry(name, from, until, { kind: "agent", threadId });
    const rows = researchActivity(
      [
        agent("design", 0, 9, "a"),
        agent("design/review/1", 10, 19, "b"),
        agent("design/fix/1", 20, 29, "a"),
        agent("design/review/2", 30, 39, "c"),
      ],
      [
        turn("claude", 0, 9, { threadId: "a" }),
        turn("claude", 10, 19, { threadId: "b" }),
        turn("claude", 20, 29, { threadId: "a" }),
        turn("codex", 30, 34, { threadId: "c", limited: true }),
        turn("claude", 35, 39, { threadId: "c", tookOver: true }),
      ],
    );
    expect(
      rows.flatMap(({ work }) => ("ownWork" in work ? [[work.step, work.type, work.ownWork]] : [])),
    ).toEqual([
      ["design", "agent", false],
      ["design/review/1", "agent", true],
      ["design/fix/1", "agent", false],
      ["design/review/2", "agent", false],
      ["design/review/2", "tookOver", true],
    ]);
  });

  it("tells what the person asked after the study, and what the Orchestrator had done", () => {
    const turn = (from: number, to: number) => ({
      threadId: "writer",
      instanceId: "claude",
      model: "m",
      startedAt: at(from),
      endedAt: at(to),
      limited: false,
      tookOver: false,
      resumesAt: null,
    });
    const steps = [entry("paper", 0, 10, { kind: "agent", threadId: "writer" })];
    const rows = researchActivity(steps, [turn(0, 10), turn(21, 24), turn(30, 31)]);
    expect(rows.map(({ work, stage }) => [work.type, stage])).toEqual([
      ["agent", "paper"],
      ["asked", "paper"],
      ["asked", "paper"],
    ]);
    const task = {
      id: "task-1",
      lead: "paper",
      stage: "paper" as const,
      title: "Fix the writing",
      threadId: "writer",
      by: "agent" as const,
      startedAt: at(20),
      endedAt: at(25),
      failed: false,
    };
    expect(withTasks(rows, [task]).map(({ work }) => work.type)).toEqual([
      "agent",
      "task",
      "asked",
    ]);
  });

  it("keeps an attempt of an experiment in one row, and names no agent it does not know", () => {
    const rows = researchActivity(
      [
        entry("run/a/1/start", 0, 0),
        entry("run/a/1/look/1", 1, 1, { result: { status: "running" } }),
        entry("run/a/1/look/2", 9, 10, { result: { status: "failed" } }),
        entry("run/a/1/repair", 11, 12, { kind: "agent", threadId: "gone" }),
        entry("run/a/2/start", 13, 13),
        entry("run/b/1/start", 14, 14),
        entry("run/b/1/colab", 14, 20, { kind: "agent", threadId: "gone" }),
        entry("citations/check/1", 21, 22, { result: ["x"] }),
      ],
      [],
    );
    expect(told(rows)).toEqual([
      ["08:00", "python", "experiment"],
      ["08:11", null, "agent"],
      ["08:13", "python", "experiment"],
      ["08:14", null, "agent"],
      ["08:21", "coordinator", "check"],
    ]);
    expect(rows[0]).toMatchObject({ endedAt: at(10), work: { state: "failed" } });
    expect(new Set(rows.map(({ stage }) => stage))).toEqual(new Set(["experiments"]));
    expect(rows[2]?.endedAt).toBeNull();
  });
});

it("tells what an agent step does", () => {
  expect(
    [
      "implement/data/review/2",
      "code/main/1/compare",
      "run/a/2/repair",
      "paper/revise/1",
      "design",
      "explore/2",
      "paper/drafts",
      "paper/revised/1/restore",
      "paper/council/critic/visuals",
      "paper/council/check/story/2",
      "paper/council/fix/1",
    ]
      .map(agentWork)
      .map(({ type, of }) => `${type} ${of}`),
  ).toEqual([
    "review implement/data",
    "compare code/main/1/compare",
    "repair a",
    "again paper",
    "work design",
    "work explore/2",
    "drafts paper",
    "restore paper",
    "critic visuals",
    "check story",
    "fix paper/council",
  ]);
});

it("shows the results in a metrics file, not its setup or its rows", () => {
  const metrics = {
    config: { epochs: 3 },
    n_seeds: 5,
    test: { f1: 0.5, note: "x", none: null },
    fits: [{ f1: 1 }],
  };
  expect(metricNumbers(metrics)).toEqual([["test.f1", 0.5]]);
  expect(metricNumbers({ ...metrics, summary: { macro_f1: 0.4 } })).toEqual([["macro_f1", 0.4]]);
  expect(metricNumbers(null)).toEqual([]);
});

it("puts the search with the experiments and the further analyses with the analysis", () => {
  expect(
    ["explore/baseline", "explore/1", "further-analyses", "further-analyses/select"].map(
      stageOfStep,
    ),
  ).toEqual(["experiments", "experiments", "analysis", "analysis"]);
});

it("offers a document once its step has ended", () => {
  expect(
    researchDocuments([
      { name: "intake", endedAt: "x" },
      { name: "assess", endedAt: "x" },
      { name: "design", endedAt: null },
    ]),
  ).toEqual(["memory", "assessment"]);
});

it("tells of questions and of runs that stopped by themselves", () => {
  const run = { runId: "a", pauses: 1, resumesAt: null, endedAt: null };
  const kinds = (status: string, extra = {}, questions: Array<never> = []) =>
    researchNews([{ run: { ...run, status, ...extra } as never, questions }]).map(
      ({ kind }) => kind,
    );
  expect(kinds("waiting", {}, [{ name: "q", askedAt: "1" } as never])).toEqual(["decision"]);
  expect(kinds("paused")).toEqual(["paused"]);
  expect(kinds("paused", { resumesAt: "soon" })).toEqual([]);
  expect(kinds("completed")).toEqual(["finished"]);
  expect(kinds("cancelled")).toEqual([]);
});

describe("agentsReady", () => {
  const provider = (status: string, enabled = true) =>
    ({ enabled, status, message: null }) as never;
  const none = { defaultModelSelection: null };

  it("welcomes only once the server has looked and found no agent", () => {
    expect(agentsReady([], none)).toBe("checking");
    expect(agentsReady([provider("error"), provider("disabled", false)], none)).toBe("none");
    expect(agentsReady([], { defaultModelSelection: { model: "m" } as never })).toBe("ready");
  });
});

it("keeps a quoted part of an ssh command together", () => {
  expect(
    commandParts(`ssh -i "C:\\Users\\Jane Doe\\key" -o 'StrictHostKeyChecking no'  root@host`),
  ).toEqual([
    "ssh",
    "-i",
    "C:\\Users\\Jane Doe\\key",
    "-o",
    "StrictHostKeyChecking no",
    "root@host",
  ]);
  expect(commandParts("ssh -p 22 root@host")).toEqual(["ssh", "-p", "22", "root@host"]);
});
