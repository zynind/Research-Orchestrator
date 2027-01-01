// What the agent of the Control center uses to steer a study. app.mjs puts it on the agents' PATH as research-app.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = join(import.meta.dirname, "..");
const server = [join(root, "app/dist/bin.mjs"), join(root, "t3code/apps/server/dist/bin.mjs")].find(existsSync);
const [given, action, ...rest] = process.argv.slice(2);
const data = given === "-" ? readFileSync(join(root, "tools/research-app.data"), "utf8") : given;
// What this file loads later works on the same data.
process.env.RESEARCH_DATA = data;
// An agent reads the reason, not where in this file it came from.
process.on("uncaughtException", ({ message }) => {
  console.error(message);
  // Nobody reads the output of these two: their task says that they failed.
  if (action === "takeover" || action === "follow" || action === "watch")
    try {
      study(rest[0]).close(rest[1], { failed: true, answer: message });
    } catch {
      // The study is out of reach too.
    }
  process.exit(1);
});

const USAGE = `research-app list                                    the studies, newest first
research-app status <run>                            how a study stands, and what it asks
research-app answer <run> "<choice>" ["<reason>"]    answer its open question with one of its choices
research-app resume <run>                            go on with a paused study
research-app cancel <run> "<reason>"                 end it for good
research-app start "<folder>" ["<paper language>"] ['<more input as JSON>']   research a folder; what an earlier study left there moves to .research/archive

Extra work. Each piece shows in the app under its stage: plan, design, experiments, analysis, literature, or paper.
research-app insert <run> <stage> "<title>" "<instructions>"       into a study at work: the agent of that stage does it at its turn
research-app tell <run> <stage> "<title>" "<instructions>"         after a study ended: the agent of that stage, which knows its own work
research-app tell <run> <stage> "<title>" "<instructions>" new ["<model>"]   at any time: a new agent in a thread of its own
research-app switch <run> <stage> "<model>" "<title>" "<instructions>"       another model takes over the agent of that stage, in its thread: at once when it is at work, and it may write everything again
research-app ask <run> "<message>" ["new"] ["<model>"]                tell the Orchestrator of a study something, in its chat in the app
research-app models ["<part of a name>"]                           the models that can work here. Without a part of a name, a short list
research-app begin <run> <stage> "<title>" <your thread id>        note that you do it yourself, before you start
research-app end <run> <task> ["failed"]                           note that you are done
research-app wait <run> <task>                                     wait up to 100 seconds for a task and show its answer
research-app tasks <run>                                           all of them

Everything the app can do, for agents outside it.
research-app connect                                 let Claude Code, Codex, and Antigravity on this computer control the app
research-app mcp                                     the MCP server they use
research-app use ["<tool>"] ['<input as JSON>']       one of its tools from a terminal. Without a name, all of them

The paper.
research-app writing                                 how a paper is planned and written: read it before you plan or change one
research-app check-paper <run>                       what a program notices in it, and its argument by the first sentence of each paragraph`;

/** The step whose agent leads the work of a stage. */
const LEADS = { plan: "assess", design: "design", experiments: "implement/data", analysis: "analyst", literature: "literature", paper: "paper" };

const app = (args, input) =>
  spawnSync(process.execPath, [server, ...args, "--base-dir", data, ...(args[1] === "signal" || args[0] === "project" ? [] : ["--json"])], {
    encoding: "utf8", windowsHide: true, maxBuffer: 2 ** 28, input,
  });
/** As `workflow`, for reads that need not wait for each other: each starts the whole app. */
const together = (...calls) =>
  Promise.all(
    calls.map(
      (args) =>
        new Promise((resolve, reject) => {
          const child = spawn(process.execPath, [server, "workflow", ...args, "--base-dir", data, "--json"], { windowsHide: true });
          let [out, error] = ["", ""];
          child.stdout.setEncoding("utf8").on("data", (text) => (out += text));
          child.stderr.setEncoding("utf8").on("data", (text) => (error += text));
          child.on("error", reject).on("close", (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error((error || out).trim()))));
        }),
    ),
  );
/** The flags for a model written as research-app models lists it, such as "codex/gpt reasoningEffort=high". */
function modelFlags(text) {
  const [name, ...options] = text.trim().split(/\s+/);
  const cut = name.indexOf("/");
  const [provider, model] = [name.slice(0, cut), name.slice(cut + 1)];
  // The list is cut off after some matches; the app itself refuses a name it does not know.
  const known = cut > 0 && models(model).some((each) => each.providerInstanceId === provider && (each.omittedModels > 0 || each.models.some(({ id }) => id === model)));
  if (!known) throw new Error(`There is no model "${name}". Write it as "research-app models" lists it.`);
  return ["--provider", provider, "--model", model, ...options.flatMap((option) => ["--option", option])];
}
function models(search) {
  const found = app(["thread", "models", ...(search ? [search] : [])]);
  if (found.status !== 0) throw new Error((found.stderr || found.stdout).trim());
  // One that is off, signed out, or not installed says so there.
  return JSON.parse(found.stdout).filter(({ constraints }) => constraints.length === 0);
}
function workflow(...args) {
  const done = app(["workflow", ...args]);
  if (done.status !== 0) throw new Error((done.stderr || done.stdout || String(done.error)).trim());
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
  /** Changes the list while no other command does: several agents may be started at once. */
  const update = (change) => {
    mkdirSync(join(project, ".research"), { recursive: true });
    const lock = `${file}.lock`;
    const until = Date.now() + 10_000;
    for (;;)
      try {
        mkdirSync(lock);
        break;
      } catch (error) {
        // One that was killed leaves its lock behind.
        if (error.code !== "EEXIST" && error.code !== "EPERM") throw error;
        if (Date.now() > until) break;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      }
    try {
      const next = `${file}.${process.pid}.next`;
      writeFileSync(next, JSON.stringify(change(read()), null, 2));
      // Windows refuses the rename for a moment while the app reads the file.
      for (let tries = 1; ; tries++)
        try {
          renameSync(next, file);
          break;
        } catch (error) {
          if (tries === 40) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
        }
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  };
  return {
    project, steps, read, ended: Boolean(found.endedAt),
    add(stage, title, threadId, by) {
      if (!(stage in LEADS)) throw new Error(`The stages are: ${Object.keys(LEADS).join(", ")}`);
      let id;
      update((tasks) => {
        id = `task-${tasks.length + 1}`;
        return [...tasks, { id, stage, title, threadId, by, startedAt: new Date().toISOString(), endedAt: null, failed: false }];
      });
      return id;
    },
    change(id, change) {
      if (!read().some((task) => task.id === id)) throw new Error(`There is no ${id}.`);
      update((tasks) => tasks.map((task) => (task.id === id ? { ...task, ...change } : task)));
    },
    close(id, change) {
      this.change(id, { endedAt: new Date().toISOString(), ...change });
    },
  };
}
const taskLine = (task) => `${task.id}  ${task.by === "workflow" ? "inserted" : task.endedAt === null ? "at work" : task.failed ? "failed" : "done"}  ${task.stage}: ${task.title}`;
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch ({ code }) {
    return code === "EPERM";
  }
};
/** The tasks of a study. One whose process was killed, as when the computer shut down, is followed again. */
async function tasksOf(at) {
  for (const task of at.read()) {
    if (task.endedAt !== null || task.pid === undefined || alive(task.pid)) continue;
    if (task.threadId === null) at.close(task.id, { failed: true, answer: "It stopped before its agent began." });
    else await later("watch", run, task.id, "");
  }
  return at.read();
}
/** The state of a thread, or null while the app is closed. */
function threadNow(threadId) {
  const shown = app(["thread", "show", threadId, "--messages", "5"]);
  return shown.status === 0 ? JSON.parse(shown.stdout) : null;
}
const AT_WORK = new Set(["preparing", "queued", "starting", "running", "waiting"]);
/** Waits for an agent whose app was closed or that asked the person something: it goes on after both. */
async function outcomeOf(threadId) {
  let ends = 0;
  for (let since = Date.now(); Date.now() - since < 7 * 86_400_000; await sleep(10_000)) {
    const now = threadNow(threadId);
    if (now === null || AT_WORK.has(now.thread.status) || now.thread.pendingRequestCount > 0) {
      ends = 0;
      continue;
    }
    const failed = !["completed", "idle"].includes(now.thread.status);
    // After a restart the turn is cancelled for a moment before it goes on.
    if (failed && ++ends < 6) continue;
    const said = now.messages.findLast(({ role }) => role === "assistant")?.text;
    return { failed, answer: String((failed ? now.error : null) ?? said ?? "").slice(-4_000) };
  }
  return { failed: true, answer: "The app stayed closed, or a question stayed open, for a week." };
}
// A thread that was just started is waited for with a short question, which it answers after its work.
const CLOSE = "Close with one or two sentences for the person: what did you do, and what is left?";
/** Sends a message and waits for the answer, also over a restart of the app and a question to the person. */
async function send(threadId, message, ...flags) {
  const before = threadNow(threadId)?.thread.latestRunId;
  const done = app(["thread", "send", threadId, "-", "--wait", ...flags], message);
  let status = null;
  try {
    ({ status } = JSON.parse(done.stdout));
  } catch {
    // The app closed meanwhile, or refused the message.
  }
  if (done.status === 0 || (status !== null && status !== "waiting")) return { failed: done.status !== 0, answer: replyOf(done) };
  if (status === null) {
    // Until the app is back nobody knows whether the message arrived.
    let now;
    for (let tries = 0; (now = threadNow(threadId)) === null && tries < 360; tries++) await sleep(10_000);
    // Its work counts also when the closing question got lost.
    const lost = now?.thread.latestRunId === before && !AT_WORK.has(now.thread.status) && message !== CLOSE;
    if (now === null || lost) return { failed: true, answer: replyOf(done) };
  }
  return outcomeOf(threadId);
}
/** Works on for longer than a command of another agent may take, so on its own. */
async function later(action, run, id, message) {
  const follow = spawn(process.execPath, [import.meta.filename, data, action, run, id], { detached: true, stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
  await new Promise((done) => follow.stdin.end(message, done));
  follow.unref();
}
function insert(project, stage, title, instructions) {
  const file = join(project, ".research/instructions.md");
  const known = existsSync(file) ? readFileSync(file, "utf8").trimEnd() : "";
  writeFileSync(file, `${known}${known ? "\n" : ""}- For the stage ${stage}, ${title}: ${instructions.trim().replaceAll(/\r?\n/g, "\n  ")}\n`);
}
/** What an agent said at the end of its turn. */
function replyOf(done) {
  let answer = "";
  try {
    const found = JSON.parse(done.stdout);
    answer = found.reply ?? found.error ?? "";
  } catch {
    answer = (done.stderr || done.stdout || "").trim();
  }
  return (typeof answer === "string" ? answer : JSON.stringify(answer)).slice(-4_000);
}
const [run, text, more, last, fresh, model] = rest;
if (action === "list") {
  for (const each of workflow("list", "--limit", "50").filter(({ workflow: name }) => name === "research")) console.log(line(each));
} else if (action === "status" && run) {
  const [{ run: found, steps }, questions] = await together(["show", run], ["questions"]);
  console.log(line(found));
  for (const step of steps.filter(({ status }) => status === "running")) console.log(`now: ${step.name} since ${step.startedAt}`);
  const question = questions.find((each) => each.runId === run);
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
  // The agents work in projects of the app, as the form adds one too. A folder that is one already stays it.
  const added = app(["project", "add", project]);
  if (added.status !== 0 && !/already|exists/i.test(added.stderr + added.stdout)) throw new Error((added.stderr || added.stdout).trim());
  // The key the form uses, so that a folder is never researched twice at once.
  const folder = /^(?:[a-z]:|\\\\)/i.test(project) ? project.replaceAll("/", "\\").toLowerCase() : project;
  const asked = Date.now();
  for (let key = folder; ; ) {
    const { run: started } = workflow("start", "research", "--input", JSON.stringify({ project, ...(text ? { language: text } : {}), ...(more ? JSON.parse(more) : {}) }), "--key", key);
    if (!started.endedAt) {
      const old = Date.parse(started.startedAt ?? started.createdAt) < asked;
      console.log(`${line(started)}${old ? "\nThis folder already had a study that has not ended. It goes on as it was, and nothing of this request was used." : ""}`);
      break;
    }
    key = `${folder}#${started.runId}`;
  }
} else if (action === "tasks" && run) {
  console.log((await tasksOf(study(run))).map(taskLine).join("\n") || "There are none yet.");
} else if (action === "begin" && last) {
  console.log(study(run).add(text, more, last, "orchestrator"));
} else if (action === "insert" && last) {
  const at = study(run);
  if (at.ended) throw new Error("This study has ended, so nobody would read it. Use tell or begin.");
  const id = at.add(text, more, null, "workflow");
  insert(at.project, text, more, last);
  console.log(`${id} is in .research/instructions.md. Every agent reads it at its next turn.`);
} else if (action === "end" && text) {
  study(run).close(text, { failed: more === "failed" });
  console.log(`${text} is done.`);
} else if (action === "tell" && last) {
  const at = study(run);
  const agent = fresh === "new" ? undefined : at.steps.find(({ name }) => name === LEADS[text]);
  if (fresh !== "new" && !at.ended) throw new Error("The study is at work and may need this agent. Use insert, or tell a new agent.");
  if (fresh !== "new" && text in LEADS && !agent?.threadId) throw new Error(`No agent worked on ${text}. Tell a new one.`);
  if (model) modelFlags(model);
  const id = at.add(text, more, agent?.threadId ?? null, "agent");
  if (model) at.change(id, { model });
  await later("follow", run, id, last);
  console.log(`${id} was given to ${agent ? `the agent of ${text}` : "a new agent"}. See its answer with: research-app wait ${run} ${id}`);
} else if (action === "switch" && fresh) {
  const [stage, wanted, title, instructions] = [text, more, last, fresh];
  const at = study(run);
  if (!(stage in LEADS)) throw new Error(`The stages are: ${Object.keys(LEADS).join(", ")}`);
  const threadId = at.steps.find(({ name }) => name === LEADS[stage])?.threadId;
  if (!threadId) throw new Error(`No agent works on ${stage} yet. The person chooses who writes the paper, and the order of the models, in Settings > Research.`);
  const flags = modelFlags(wanted);
  const atWork = at.steps.some((step) => step.threadId === threadId && step.status === "running");
  // A turn under way gets the other model with the message that stops it.
  const changed = atWork ? null : app(["thread", "configure", threadId, ...flags]);
  if (changed && changed.status !== 0) throw new Error((changed.stderr || changed.stdout).trim());
  // The program reads the files of an agent that is not at work, so what it should do waits for its turn.
  if (!at.ended && !atWork) {
    const id = at.add(stage, title, threadId, "workflow");
    insert(at.project, stage, title, instructions);
    console.log(`${wanted} does the work of ${stage} from its next turn on, with your instructions as ${id}. That agent is not at work now.`);
  } else {
    if (stage === "paper" && existsSync(join(at.project, "paper")))
      await import("../workflows/research/lib.ts").then(({ keepDraft }) => keepDraft(at.project));
    const id = at.add(stage, title, threadId, "agent");
    at.change(id, { model: wanted });
    await later(atWork ? "takeover" : "follow", run, id, instructions);
    console.log(`${wanted} ${atWork ? "stops the turn under way and takes over" : "goes on"} in the thread of ${stage}, as ${id}. See its answer with: research-app wait ${run} ${id}`);
  }
} else if (action === "takeover" && text) {
  const at = study(run);
  at.change(text, { pid: process.pid });
  const { threadId, model: taker, stage, title } = at.read().find(({ id }) => id === text);
  const instructions = readFileSync(0, "utf8").trim();
  // It may have ended its turn meanwhile, and the program goes on with its files.
  if (!at.ended && !at.steps.some((step) => step.threadId === threadId && step.status === "running")) {
    const changed = app(["thread", "configure", threadId, ...modelFlags(taker)]);
    if (changed.status !== 0) throw new Error((changed.stderr || changed.stdout).trim());
    insert(at.project, stage, title, instructions);
    at.change(text, { by: "workflow" });
    process.exit(0);
  }
  const done = await send(threadId, `${instructions}

---

The person put you on this work in place of the model that did it until now. Judge what is there for yourself: keep what is good, and write again what is not, from the start when the person asks for that. The task, its rules, and what has to be submitted stay those of this thread, so finish the task and submit its result.`, "--restart", ...modelFlags(taker));
  at.close(text, done);
} else if (action === "watch" && text) {
  const at = study(run);
  at.change(text, { pid: process.pid });
  at.close(text, await outcomeOf(at.read().find(({ id }) => id === text).threadId));
} else if (action === "ask" && text) {
  const { ask } = await import("./mcp.mjs");
  console.log(await ask({ run, message: text, new_chat: more === "new", model: more === "new" ? last : more }));
} else if (action === "connect") {
  const { connect } = await import("./connect.mjs");
  const says = { connected: "connected. Start it again to use it.", missing: "not on this computer" };
  for (const { name, state, problem } of connect()) console.log(`${name}: ${says[state] ?? problem}`);
} else if (action === "mcp") {
  await (await import("./mcp.mjs")).serve();
} else if (action === "use") {
  const { TOOLS, use } = await import("./mcp.mjs");
  if (!run) console.log(TOOLS.map(({ name, description }) => `${name}: ${description}`).join("\n\n"));
  else for (const part of await use(run, text ? JSON.parse(text) : {})) console.log(part.type === "text" ? part.text : `(${part.mimeType})`);
} else if (action === "models") {
  for (const { providerInstanceId, models: found } of models(run))
    for (const { id, label, options = [] } of found)
      console.log([`${providerInstanceId}/${id}`, label ? `(${label})` : "", ...options.map((option) => `${option.id}=${option.values.join("|")}`)].filter(Boolean).join("  "));
} else if (action === "follow" && text) {
  const at = study(run);
  at.change(text, { pid: process.pid });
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
    // Without a model of its own it works on the one of that stage's agent: the app has no default until the person sets one.
    const like = at.steps.find(({ name }) => name === LEADS[task.stage])?.threadId ?? at.steps.find((step) => step.threadId)?.threadId;
    const { instanceId, model: same, options = [] } = task.model ? {} : JSON.parse(app(["thread", "configure", like]).stdout);
    const chosen = task.model
      ? modelFlags(task.model)
      : ["--provider", instanceId, "--model", same, ...options.flatMap(({ id, value }) => ["--option", `${id}=${value}`])];
    const begun = app(["thread", "start", at.project, "-", "--local", "--title", task.title, ...chosen], message);
    if (begun.status !== 0) {
      at.close(text, { failed: true, answer: (begun.stderr || begun.stdout).trim() });
      process.exit(1);
    }
    const started = JSON.parse(begun.stdout);
    threadId = started.threadId ?? started.thread?.id;
    at.change(text, { threadId });
  }
  let done = await send(threadId, task.threadId === null ? CLOSE : message);
  // At a usage limit the app moves the thread to the next model, which carries on by itself.
  if (done.failed && /limit|quota/i.test(done.answer)) {
    await sleep(90_000);
    done = await send(threadId, CLOSE);
  }
  at.close(text, done);
} else if (action === "wait" && text) {
  const at = study(run);
  let task;
  await tasksOf(at);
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
