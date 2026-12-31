// What the agent of the Control center uses to steer a study. app.mjs puts it on the agents' PATH as research-app.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = join(import.meta.dirname, "..");
const server = [join(root, "app/dist/bin.mjs"), join(root, "t3code/apps/server/dist/bin.mjs")].find(existsSync);
const [data, action, ...rest] = process.argv.slice(2);
// An agent reads the reason, not where in this file it came from.
process.on("uncaughtException", ({ message }) => {
  console.error(message);
  process.exit(1);
});

const USAGE = `research-app list                                    the studies, newest first
research-app status <run>                            how a study stands, and what it asks
research-app answer <run> "<choice>" ["<reason>"]    answer its open question with one of its choices
research-app resume <run>                            go on with a paused study
research-app cancel <run> "<reason>"                 end it for good
research-app start "<folder>" ["<paper language>"]   research a folder again; what is there moves to .research/archive

Extra work. Each piece shows in the app under its stage: plan, design, experiments, analysis, literature, or paper.
research-app insert <run> <stage> "<title>" "<instructions>"       into a study at work: the agent of that stage does it at its turn
research-app tell <run> <stage> "<title>" "<instructions>"         after a study ended: the agent of that stage, which knows its own work
research-app tell <run> <stage> "<title>" "<instructions>" new     at any time: a new agent in a thread of its own
research-app begin <run> <stage> "<title>" <your thread id>        note that you do it yourself, before you start
research-app end <run> <task> ["failed"]                           note that you are done
research-app wait <run> <task>                                     wait up to 100 seconds for a task and show its answer
research-app tasks <run>                                           all of them

The paper.
research-app writing                                 how a paper is planned and written: read it before you plan or change one
research-app check-paper <run>                       what a program notices in it, and its argument by the first sentence of each paragraph`;

/** The step whose agent leads the work of a stage. */
const LEADS = { plan: "assess", design: "design", experiments: "implement/data", analysis: "analyst", literature: "literature", paper: "paper" };

const app = (args, input) =>
  spawnSync(process.execPath, [server, ...args, "--base-dir", data, ...(args[1] === "signal" ? [] : ["--json"])], {
    encoding: "utf8", windowsHide: true, maxBuffer: 2 ** 28, input,
  });
function workflow(...args) {
  const done = app(["workflow", ...args]);
  if (done.status !== 0) {
    console.error((done.stderr || done.stdout || String(done.error)).trim());
    process.exit(1);
  }
  return args[0] === "signal" ? null : JSON.parse(done.stdout);
}
const questionOf = (runId) => workflow("questions").find((question) => question.runId === runId);
const line = (run) => [run.runId, run.status, run.title, run.detail].filter(Boolean).join("  ");
const choicesOf = ({ request }) => (request?.choices ?? []).map((choice) => (typeof choice === "string" ? choice : choice.value));

/** The study's folder, and its tasks, which the app reads from the same file. */
function study(runId) {
  const { run: found, steps } = workflow("show", runId);
  const project = steps.find(({ name }) => name === "intake")?.result?.project;
  if (!project) throw new Error("This study has not read its folder yet.");
  const file = join(project, ".research/tasks.json");
  const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
  const write = (tasks) => {
    mkdirSync(join(project, ".research"), { recursive: true });
    writeFileSync(`${file}.next`, JSON.stringify(tasks, null, 2));
    renameSync(`${file}.next`, file);
  };
  return {
    project, steps, read, ended: Boolean(found.endedAt),
    add(stage, title, threadId, by) {
      if (!(stage in LEADS)) throw new Error(`The stages are: ${Object.keys(LEADS).join(", ")}`);
      const tasks = read();
      const id = `task-${tasks.length + 1}`;
      write([...tasks, { id, stage, title, threadId, by, startedAt: new Date().toISOString(), endedAt: null, failed: false }]);
      return id;
    },
    change(id, change) {
      if (!read().some((task) => task.id === id)) throw new Error(`There is no ${id}.`);
      write(read().map((task) => (task.id === id ? { ...task, ...change } : task)));
    },
    close(id, change) {
      this.change(id, { endedAt: new Date().toISOString(), ...change });
    },
  };
}
const taskLine = (task) => `${task.id}  ${task.by === "workflow" ? "inserted" : task.endedAt === null ? "at work" : task.failed ? "failed" : "done"}  ${task.stage}: ${task.title}`;
const [run, text, more, last, fresh] = rest;
if (action === "list") {
  for (const each of workflow("list", "--limit", "50").filter(({ workflow: name }) => name === "research")) console.log(line(each));
} else if (action === "status" && run) {
  const { run: found, steps } = workflow("show", run);
  console.log(line(found));
  for (const step of steps.filter(({ status }) => status === "running")) console.log(`now: ${step.name} since ${step.startedAt}`);
  const question = questionOf(run);
  if (question) {
    console.log(`\nIt asks the person: ${question.request?.title}\n${question.request?.data?.body ?? ""}`);
    console.log(`\nChoices: ${choicesOf(question).join(" | ")}`);
  }
} else if (action === "answer" && run && text) {
  const question = questionOf(run);
  if (!question) throw new Error("This study asks nothing now.");
  if (!choicesOf(question).includes(text)) throw new Error(`The choices are: ${choicesOf(question).join(" | ")}`);
  workflow("signal", JSON.stringify({ choice: text, ...(more ? { reason: more } : {}) }), "--run", run, "--wait", question.name);
  console.log(`Answered "${text}".`);
} else if (action === "resume" && run) {
  console.log(line(workflow("resume", run).run));
} else if (action === "cancel" && run) {
  console.log(line(workflow("cancel", run, ...(text ? ["--reason", text] : [])).run));
} else if (action === "start" && run) {
  const project = resolve(run);
  if (!existsSync(project)) throw new Error(`Folder not found: ${project}`);
  // The key the form uses, so that a folder is never researched twice at once.
  const folder = /^(?:[a-z]:|\\\\)/i.test(project) ? project.replaceAll("/", "\\").toLowerCase() : project;
  for (let key = folder; ; ) {
    const { run: started } = workflow("start", "research", "--input", JSON.stringify({ project, ...(text ? { language: text } : {}) }), "--key", key);
    if (!started.endedAt) {
      console.log(line(started));
      break;
    }
    key = `${folder}#${started.runId}`;
  }
} else if (action === "tasks" && run) {
  console.log(study(run).read().map(taskLine).join("\n") || "There are none yet.");
} else if (action === "begin" && last) {
  console.log(study(run).add(text, more, last, "orchestrator"));
} else if (action === "insert" && last) {
  const at = study(run);
  if (at.ended) throw new Error("This study has ended, so nobody would read it. Use tell or begin.");
  const id = at.add(text, more, null, "workflow");
  const file = join(at.project, ".research/instructions.md");
  const known = existsSync(file) ? readFileSync(file, "utf8").trimEnd() : "";
  writeFileSync(file, `${known}${known ? "\n" : ""}- For the stage ${text}, ${more}: ${last.trim().replaceAll(/\r?\n/g, "\n  ")}\n`);
  console.log(`${id} is in .research/instructions.md. Every agent reads it at its next turn.`);
} else if (action === "end" && text) {
  study(run).close(text, { failed: more === "failed" });
  console.log(`${text} is done.`);
} else if (action === "tell" && last) {
  const at = study(run);
  const agent = fresh === "new" ? undefined : at.steps.find(({ name }) => name === LEADS[text]);
  if (fresh !== "new" && !at.ended) throw new Error("The study is at work and may need this agent. Use insert, or tell a new agent.");
  if (fresh !== "new" && text in LEADS && !agent?.threadId) throw new Error(`No agent worked on ${text}. Tell a new one.`);
  const id = at.add(text, more, agent?.threadId ?? null, "agent");
  // On its own, as an agent may work for longer than a command of another agent may take.
  const follow = spawn(process.execPath, [import.meta.filename, data, "follow", run, id], { detached: true, stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
  await new Promise((done) => follow.stdin.end(last, done));
  follow.unref();
  console.log(`${id} was given to ${agent ? `the agent of ${text}` : "a new agent"}. See its answer with: research-app wait ${run} ${id}`);
} else if (action === "follow" && text) {
  const at = study(run);
  const task = at.read().find(({ id }) => id === text);
  const message = `${readFileSync(0, "utf8").trim()}

---

The Orchestrator of the research study in the folder ${at.project} gives you this task for the person. Read .research/STATE.md first unless you know the study. ${
    at.ended
      ? "The study has ended. Change its files yourself, and only what the task needs."
      : `The study is at work, and other agents use its files. Read what you need, but write only in .research/extra/${text}/.`
  } Every result in the paper still comes from a measured file, through its macro. After a change to the paper, build it with tectonic in paper/ and look at the pages. ${
    task.stage === "paper" ? 'Run "research-app writing" before you write, and "research-app check-paper ' + run + '" after. ' : ""
  }Close with one or two sentences about what you changed. Do not call t3_submit_output.`;
  let { threadId } = task;
  if (threadId === null) {
    // It works on the model of that stage's agent: the app has no default to fall back on until the person sets one.
    const like = at.steps.find(({ name }) => name === LEADS[task.stage])?.threadId ?? at.steps.find((step) => step.threadId)?.threadId;
    const { instanceId, model, options = [] } = JSON.parse(app(["thread", "configure", like]).stdout);
    const chosen = ["--provider", instanceId, "--model", model, ...options.flatMap(({ id, value }) => ["--option", `${id}=${value}`])];
    const begun = app(["thread", "start", at.project, "-", "--local", "--title", task.title, ...chosen], message);
    if (begun.status !== 0) {
      at.close(text, { failed: true, answer: (begun.stderr || begun.stdout).trim() });
      process.exit(1);
    }
    const started = JSON.parse(begun.stdout);
    threadId = started.threadId ?? started.thread?.id;
    at.change(text, { threadId });
  }
  // A thread that was just started is waited for with a short question, which it answers after its work.
  const close = "Close with one or two sentences for the person: what did you do, and what is left?";
  let done = app(["thread", "send", threadId, "-", "--wait"], task.threadId === null ? close : message);
  // At a usage limit the app moves the thread to the next model, which carries on by itself.
  if (done.status !== 0 && /limit|quota/i.test(done.stdout + done.stderr)) {
    await sleep(90_000);
    done = app(["thread", "send", threadId, "-", "--wait"], close);
  }
  let answer = "";
  try {
    const found = JSON.parse(done.stdout);
    answer = found.reply ?? found.error ?? "";
  } catch {
    answer = (done.stderr || done.stdout || "").trim();
  }
  at.close(text, { failed: done.status !== 0, answer: typeof answer === "string" ? answer.slice(-4_000) : JSON.stringify(answer).slice(-4_000) });
} else if (action === "wait" && text) {
  const at = study(run);
  let task;
  for (let waited = 0; waited < 50; waited++) {
    task = at.read().find(({ id }) => id === text);
    if (!task) throw new Error(`There is no ${text}.`);
    if (task.endedAt !== null) break;
    await sleep(2_000);
  }
  console.log(`${taskLine(task)}${task.answer ? `\n\n${task.answer}` : ""}${task.endedAt === null ? "\nRun this command again to go on waiting." : ""}`);
} else if (action === "writing") {
  const { PLAN_PAPER, WRITING } = await import("../workflows/research/writing.ts");
  console.log(["# Plan it first", ...Object.values(PLAN_PAPER), "# Then write it", WRITING].join("\n\n"));
} else if (action === "check-paper" && run) {
  const { lintPaper, paperOutline } = await import("../workflows/research/lib.ts");
  const { project } = study(run);
  console.log(`${lintPaper(project).join("\n") || "Nothing noticed."}\n${paperOutline(project).join("\n")}`);
} else {
  console.log(USAGE);
  process.exit(action === undefined || action === "help" ? 0 : 1);
}
