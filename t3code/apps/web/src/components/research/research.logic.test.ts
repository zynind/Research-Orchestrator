import { describe, expect, it } from "vite-plus/test";

import {
  agentToFollow,
  arrangeRuns,
  browsePath,
  folderAbove,
  folderKey,
  isUnread,
  modelLabel,
  paperTitle,
  researchAgents,
  researchExperiments,
  researchFolder,
  researchStages,
  stageAtWork,
  studyTitle,
  withInstruction,
} from "./research.logic";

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

describe("stageAtWork", () => {
  it("names the stage while an experiment runs, and none while a person is asked", () => {
    expect(stageAtWork({ detail: "sleep run/main-1/1/wait/2" }, false)).toBe("experiments");
    expect(stageAtWork({ detail: "ask approve-design/1" }, false)).toBeNull();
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
