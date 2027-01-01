// The MCP server with which Claude Code, Codex, Antigravity, or any other agent controls the whole app.
// An agent starts it: node scripts/mcp.mjs. It needs nothing installed, and can open the app itself.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

import { call, launcher, running } from "./connection.mjs";
import { data, root, server, url } from "./place.mjs";
import { open, reopen, stopApp } from "./update.mjs";

const GUIDE = `Research Orchestrator turns a research plan in a folder into experiments, an analysis, and a paper. The person talks to you, and you run the app for them: you open it, connect accounts, start studies, choose models, answer its questions, and pass on what they want.

Who does what: the person > you > the Orchestrator of a study > its workers (one agent for each stage). Give whole wishes to the Orchestrator with message_orchestrator: it knows the study, and splits and checks the work. Go straight to a worker with message_worker for something small in its own work. Everything you send shows in the app, where the person can also write to each of them.

How to work:
- Begin with app_status. When the app is closed, use open_app.
- Needed before a first study: at least one agent signed in, two or more are better because they review each other. Undermind (finds papers) and Google Colab (runs experiments) are optional: connect_tool. When a sign-in opens in the browser, only the person can finish it: tell them so, and look again after.
- To start a study, settle with the person: the folder, the plan, where experiments run, and the language of the paper. Ask only what you cannot find out. A study costs hours and usage, so start one only when the person wants it.
- A study stops at checkpoints: the design, the experiments, the plan of the paper, the paper. Show the person the question in short, with your recommendation, and answer with their decision. Decide yourself only when they told you to.
- Studies take hours. wait_for_study returns as soon as something changes; call it again, or come back later. A paused study says why: repair the cause, then resume_study.
- Write instructions for agents precisely: what to do, in which files, what must stay, and how to tell that it is done. Pass on the person's own words where they matter.
- Results come only from measured files. Never ask an agent to change a number, and never write one yourself.
- Before you delete, cancel, or start something again, ask the person.`;

const STAGES = ["plan", "design", "experiments", "analysis", "literature", "paper"];
const LEADS = { plan: "assess", design: "design", experiments: "implement/data", analysis: "analyst", literature: "literature", paper: "paper" };
const DOCUMENTS = {
  state: ".research/STATE.md", assessment: ".research/assessment.md", plan: ".research/plan.md", literature: ".research/literature.md",
  analysis: ".research/analysis/final.md", results: ".research/analysis/results.json", paper_plan: ".research/paper-plan.md",
  paper: "paper/main.pdf", paper_source: "paper/main.tex", references: "paper/refs.bib", pages: ".research/preview",
};
const AGENTS = { claude: "claudeAgent", codex: "codex", gemini: "antigravity" };
/** The same servers as the Research page of the settings adds. */
const CONNECTIONS = {
  undermind: {
    name: "undermind",
    config: {
      enabled: true,
      transport: {
        type: "http", url: "https://mcp.undermind.ai/mcp", headers: [],
        oauth: { clientId: "https://zynind.github.io/Research-Orchestrator/oauth-client.json" },
      },
    },
  },
  colab: {
    name: "colab-mcp",
    config: { enabled: true, transport: { type: "stdio", command: "uvx", args: ["git+https://github.com/googlecolab/colab-mcp"], env: [] } },
  },
};
const windows = process.platform === "win32";

/** Names the tool where a command names itself. */
const inTools = (text) => text.replace(/research-app wait \S+ (task-\d+)/g, 'list_work (task: "$1")').replace("Run this command again", "Ask again").replaceAll('"research-app models"', "list_models");
/** A command of research-app, as an agent inside the app uses it. */
const control = (...args) =>
  new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(root, "scripts/control.mjs"), data, ...args], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let [out, error] = ["", ""];
    child.stdout.setEncoding("utf8").on("data", (text) => (out += text));
    child.stderr.setEncoding("utf8").on("data", (text) => (error += text));
    child.on("error", fail).on("close", (code) => (code === 0 ? done(inTools(out.trim())) : fail(new Error((error || out).trim()))));
  });
const app = (args, input) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [server, ...args, "--base-dir", data, "--json"], {
    encoding: "utf8", windowsHide: true, maxBuffer: 2 ** 28, input,
  });
  if (status !== 0) throw new Error((stderr || stdout).trim());
  return JSON.parse(stdout);
};
const settings = () => call("server.getSettings");
const change = (patch) => call("server.updateSettings", { patch });
const until = async (seconds, look) => {
  for (const end = Date.now() + seconds * 1_000; ; ) {
    const found = await look();
    if (found || Date.now() > end) return found;
    await sleep(2_000);
  }
};

const named = (model) =>
  model === null || model === undefined ? null : [`${model.instanceId}/${model.model}`, ...(model.options ?? []).map(({ id, value }) => `${id}=${value}`)].join(" ");
function modelOf(text) {
  const [name, ...options] = text.trim().split(/\s+/);
  const cut = name.indexOf("/");
  if (cut < 1) throw new Error(`Write a model as list_models shows it, such as "claudeAgent/claude-opus-5-6 effort=high".`);
  return {
    instanceId: name.slice(0, cut), model: name.slice(cut + 1),
    ...(options.length > 0 ? { options: options.map((option) => ({ id: option.slice(0, option.indexOf("=")), value: option.slice(option.indexOf("=") + 1) })) } : {}),
  };
}
/** Refuses a model that is not there before it is saved as a choice. */
async function readyModel(text) {
  const model = modelOf(text);
  const list = await control("models", model.model);
  if (!list.split("\n").some((line) => line.split(/\s+/)[0] === `${model.instanceId}/${model.model}`)) throw new Error(`"${text}" cannot work here now. See list_models.`);
  return model;
}

const overview = async () => {
  const { runs, questions } = await call("workflows.subscribe");
  const { workflowRunEntries: entries } = await settings();
  return runs
    .filter(({ workflow, runId }) => workflow === "research" && !entries[runId]?.removed)
    .map((run) => ({ ...run, title: entries[run.runId]?.title ?? run.title, question: questions.find(({ runId }) => runId === run.runId) ?? null }));
};
/** "waiting" alone could mean the person or an agent. */
const statusOf = ({ status, question }) => (question ? "waits for the person" : status === "waiting" || status === "running" ? "at work" : status);
async function detail(run) {
  const { run: found, steps } = await call("workflows.get", { runId: run });
  const folder = steps.find(({ name }) => name === "intake")?.result?.project ?? null;
  return { found, steps, folder, at: steps.filter(({ status }) => status === "running").map(({ name }) => name) };
}
const folderOf = async (run) => {
  const { folder } = await detail(run);
  if (folder === null) throw new Error("This study has not read its folder yet.");
  return folder;
};
const threadOf = ({ steps }, stage) => {
  const found = steps.find(({ name }) => name === LEADS[stage])?.threadId;
  if (!found) throw new Error(`No agent has worked on ${stage} yet.`);
  return found;
};
const chatsOf = (entry) => entry?.chats ?? (entry?.askThread ? [entry.askThread] : []);

const openUrl = (address) => {
  const [command, args] = windows ? ["rundll32", ["url.dll,FileProtocolHandler", address]] : process.platform === "linux" ? ["xdg-open", [address]] : ["open", [address]];
  if (!process.env.RESEARCH_NO_WINDOW) spawn(command, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
};

/** Says something to the Orchestrator of a study, in a chat that the person sees in the app. */
export async function ask({ run, message, new_chat = false, model }) {
  const study = await detail(run);
  const folder = study.folder ?? (await folderOf(run));
  const saved = await settings();
  const entry = saved.workflowRunEntries[run] ?? {};
  const known = chatsOf(entry);
  if (known.length > 0 && !new_chat) {
    app(["thread", "send", known[0], "-", ...(model ? flags(model) : [])], message);
    return `The Orchestrator got it in its chat ${known[0]}. Read its answer with read_chat (who: "orchestrator").`;
  }
  const like = study.steps.find(({ threadId, environmentId }) => threadId && !environmentId)?.threadId;
  if (!like) throw new Error("No agent has worked on this study yet.");
  const { thread } = await call("orchestration.getThreadProjection", { threadId: like, fields: [] });
  const chosen = model ? await readyModel(model) : (saved.workflowOrchestratorModel ?? thread.modelSelection);
  const threadId = randomUUID();
  const place = [join(root, "scripts/orchestrate.ts"), join(root, "t3code/apps/web/src/components/research/orchestrate.ts")].find(existsSync);
  const { orchestrate } = await import(`file://${place.replaceAll("\\", "/")}`);
  const [line] = message.trim().split("\n");
  await call("orchestration.launchThread", {
    commandId: randomUUID(), threadId, projectId: thread.projectId, title: line.length > 60 ? `${line.slice(0, 60).trimEnd()}…` : line,
    modelSelection: chosen, runtimeMode: thread.runtimeMode, interactionMode: "default", workspaceStrategy: { type: "root" },
    initialMessage: { messageId: randomUUID(), text: orchestrate(message, { folder, runId: run, threadId }), attachments: [] },
  });
  const { askThread: _, ...rest } = entry;
  await change({ workflowRunEntries: { [run]: { ...rest, chats: [threadId, ...known] } } });
  return `A new chat with the Orchestrator has begun (${named(chosen)}). Read its answer with read_chat (who: "orchestrator").`;
}
const flags = (text) => {
  const { instanceId, model, options = [] } = modelOf(text);
  return ["--provider", instanceId, "--model", model, ...options.flatMap(({ id, value }) => ["--option", `${id}=${value}`])];
};

const later = (latest, version) => {
  const [a, b] = [latest, version].map((name) => /^(\d{4}-\d{2}-\d{2})(?:\.(\d+))?$/.exec(name ?? ""));
  return Boolean(a && b) && (a[1] === b[1] ? Number(a[2] ?? 1) > Number(b[2] ?? 1) : a[1] > b[1]);
};
const agentLine = ({ instanceId, enabled, installed, auth, version, status, message }) => ({
  agent: Object.entries(AGENTS).find(([, id]) => id === instanceId)?.[0] ?? instanceId,
  ready: enabled && installed && auth?.status !== "unauthenticated" && status !== "error",
  installed, signed_in: auth?.status ?? "unknown", ...(enabled ? {} : { turned_off: true }), version: version ?? null, ...(message ? { message } : {}),
});
const connections = async () => {
  const { servers } = await call("mcpGateway.servers");
  return Object.fromEntries(
    Object.entries(CONNECTIONS).map(([key, { name }]) => {
      const found = servers.find((each) => each.name === name);
      return [key, !found || found.unavailable === "turned-off" ? "not connected" : found.signIn === "no-sign-in" ? "connected" : found.signIn.replace("-", " ")];
    }),
  );
};
const started = async (seconds) => (await until(seconds, running)) !== null;

const run = { type: "string", description: "The id of the study, from list_studies." };
const stage = { type: "string", enum: STAGES, description: "The part of the study." };
const model = { type: "string", description: 'As list_models shows it, with its options, such as "claudeAgent/claude-opus-5-6 effort=high".' };
const wait = (most, standard) => ({ type: "number", description: `How long to wait, at most ${most} seconds. ${standard} by default.` });
const seconds = (given, most, standard) => Math.min(Math.max(given ?? standard, 1), most);
const READ = { readOnlyHint: true };
const RISKY = { destructiveHint: true };

/** Every tool: its input, and what it does. `needs` are the inputs that must be there. */
const ACTIONS = {
  app_status: {
    about: "Whether the app is open and up to date, which agents and tools are ready, which models do what, and the studies. Begin here.",
    hints: READ,
    do: async () => {
      if ((await running()) === null) return { open: false, next: "Use open_app." };
      const [{ providers }, saved, tools, studies, versions] = await Promise.all([call("server.getConfig"), settings(), connections(), overview(), launcher()]);
      return {
        open: true, address: url,
        version: versions?.version ?? "run from the code", ...(later(versions?.latest, versions?.version) ? { newer_version: versions.latest } : {}),
        agents: providers.filter(({ instanceId }) => Object.values(AGENTS).includes(instanceId) || saved.providerInstances?.[instanceId]?.enabled).map(agentLine),
        tools,
        models: { orchestrator: named(saved.workflowOrchestratorModel), writer: named(saved.workflowWriterModel), order: (saved.autoRoutePool ?? []).map(named) },
        studies: studies.map((study) => ({ run: study.runId, title: study.title, status: statusOf(study), ...(study.question ? { asks: study.question.request?.title } : {}) })),
      };
    },
  },
  open_app: {
    about: "Opens the app, and its page in the browser.",
    do: async () => {
      if ((await running()) !== null) {
        openUrl(`${url}/research`);
        return "The app was open already. Its page opens in the browser.";
      }
      open(root);
      return (await started(90)) ? "The app is open." : "The app is starting. Look at app_status in a minute.";
    },
  },
  close_app: {
    about: "Closes the app. Studies stop where they are and go on when it is opened again; experiments that run finish by themselves.",
    hints: RISKY,
    do: async () => {
      const pid = await running();
      if (pid === null) return "The app is closed already.";
      await stopApp(pid);
      return "The app is closed.";
    },
  },
  restart_app: {
    about: "Closes the app and opens it again. An agent at work is interrupted and goes on where it was, so look at app_status first and prefer a moment when a study waits for the person.",
    hints: RISKY,
    do: async () => {
      const pid = await running();
      if (pid !== null) {
        await stopApp(pid);
        await until(20, async () => (await running()) === null);
        await sleep(2_000);
      }
      reopen(root);
      return (await started(90)) ? "The app runs again." : "The app is starting. Look at app_status in a minute.";
    },
  },
  update_app: {
    about: "Installs the newest version and restarts the app. Studies and settings stay; an agent at work is interrupted and goes on where it was. Call it again while it says that it is still at work.",
    input: { wait_seconds: wait(300, 50) },
    hints: RISKY,
    do: async ({ wait_seconds }) => {
      let state = (await launcher("POST", "/check")) ?? (await launcher());
      if (state === null) throw new Error("Only an open app that was started from a downloaded zip can update itself.");
      if (!later(state.latest, state.version)) return `Version ${state.version} is the newest${state.latest ? "" : " as far as GitHub answered"}.`;
      const target = state.latest;
      if (state.step === "idle" || state.step === "failed") state = await launcher("POST", "/download");
      state = (await until(seconds(wait_seconds, 300, 50), async () => {
        const now = await launcher();
        return now && now.step !== "downloading" ? now : null;
      })) ?? (await launcher());
      if (state?.step === "downloading") return `Downloading ${target}: ${state.percent}%. Call update_app again.`;
      if (state?.step === "failed") throw new Error(`The update failed: ${state.error}`);
      if (state?.step === "ready") await launcher("POST", "/restart");
      const done = await until(60, async () => (await launcher())?.version === target);
      return done ? `The app runs version ${target}.` : `The app is restarting with ${target}. Look at app_status in a minute.`;
    },
  },

  setup_agent: {
    about: "Installs an agent the app works with, signs it in or out, or looks again after the person signed in themselves. A sign-in opens in the browser, where the person finishes it.",
    input: {
      agent: { type: "string", enum: Object.keys(AGENTS) },
      action: { type: "string", enum: ["check", "install", "sign_in", "finish_sign_in", "sign_out"] },
      code: { type: "string", description: "Only for finish_sign_in: the code or address the browser showed at the end, when the page asks to paste it." },
    },
    needs: ["agent", "action"],
    do: async ({ agent, action, code }) => {
      const instanceId = AGENTS[agent];
      const look = async () => {
        const { providers } = await call("server.refreshProviders", { instanceId, fresh: true }, 90);
        const found = providers.find((each) => each.instanceId === instanceId);
        return found ? agentLine(found) : { agent, installed: false, turned_off: true };
      };
      if (action === "check") return look();
      const saved = await settings();
      if (agent === "gemini" && !saved.providerInstances?.antigravity?.enabled)
        await change({ providerInstances: { ...saved.providerInstances, antigravity: { driver: "antigravity", ...saved.providerInstances?.antigravity, enabled: true } } });
      if (action === "install") {
        await call("provider.install.start", { instanceId });
        const state = await until(50, async () => {
          const now = await call("provider.install.subscribe", { instanceId });
          return ["succeeded", "failed", "cancelled"].includes(now.phase) ? now : null;
        });
        return state ? { phase: state.phase, message: state.message, ...(await look()) } : "It is still installing. Use the action check in a minute.";
      }
      if (action === "sign_out") {
        await call("provider.auth.logout", { instanceId });
        return look();
      }
      if (action === "finish_sign_in") {
        if (!code) throw new Error("Give the code or address the person got.");
        const { flowId } = await call("provider.auth.subscribe", { instanceId });
        if (!flowId) throw new Error("No sign-in is open. Use sign_in.");
        const { phase, message } = await call("provider.auth.complete", { instanceId, flowId, callbackUrl: code });
        return { phase, message };
      }
      const first = await call("provider.auth.start", { instanceId });
      const state = (await until(20, async () => {
        const now = await call("provider.auth.subscribe", { instanceId });
        return now.authorizationUrl || now.interaction || ["succeeded", "failed"].includes(now.phase) ? now : null;
      })) ?? first;
      const address = state.interaction?.url ?? state.authorizationUrl;
      if (state.interaction && !address) {
        openUrl(`${url}/settings/providers`);
        return "This sign-in asks for something only the page of the app can show. Settings > Providers opens in the browser; the person goes on there.";
      }
      if (address) openUrl(address);
      return {
        phase: state.phase, message: state.message, ...(address ? { address } : {}), ...(state.interaction?.userCode ? { code_to_type_there: state.interaction.userCode } : {}),
        ...(address ? { next: "The person signs in in the browser. Then use the action check, or finish_sign_in when the page shows a code." } : {}),
      };
    },
  },
  connect_tool: {
    about: "Connects or disconnects Undermind, which finds papers for the literature review, or Google Colab, which runs experiments on Google's computers. Undermind opens its sign-in in the browser. Colab asks the person to sign in when the first experiment opens its notebook.",
    input: {
      tool: { type: "string", enum: Object.keys(CONNECTIONS) },
      action: { type: "string", enum: ["connect", "check", "finish_sign_in", "disconnect"] },
      address: { type: "string", description: "Only for finish_sign_in: the whole address of the last page in the browser, the one that did not load." },
    },
    needs: ["tool", "action"],
    do: async ({ tool, action, address }) => {
      const { name, config } = CONNECTIONS[tool];
      const state = async () => (await call("mcpGateway.servers")).servers.find((each) => each.name === name);
      if (action === "check") return (await connections())[tool];
      if (action === "disconnect") {
        await change({ mcpServers: { [name]: { ...((await settings()).mcpServers[name] ?? config), enabled: false } } });
        return `${tool} is disconnected.`;
      }
      if (action === "finish_sign_in") {
        if (!address) throw new Error("Give the address of the last page in the browser.");
        await call("mcpGateway.signIn.complete", { server: name, callbackUrl: address });
        return (await connections())[tool];
      }
      await change({ mcpServers: { [name]: config } });
      const now = await until(20, async () => {
        const found = await state();
        return found && found.signIn !== "unreachable" ? found : null;
      });
      if (!now) throw new Error(`${tool} is saved, but did not answer. Is this computer online?`);
      if (now.signIn !== "signed-out") return `${tool} is connected.`;
      const { authorizationUrl } = await call("mcpGateway.signIn.start", { server: name });
      openUrl(authorizationUrl);
      return { address: authorizationUrl, next: `The person signs in to ${tool} in the browser that opened, and approves. The browser may then open a page that does not load, which is expected: they copy its whole address to you, and you use finish_sign_in. Otherwise use check.` };
    },
  },
  list_models: {
    about: "The models that can work now, with their options. Without a search, a short list of each agent.",
    input: { search: { type: "string", description: "A part of the name." } },
    hints: READ,
    do: ({ search }) => control("models", ...(search ? [search] : [])),
  },
  set_models: {
    about: "Chooses who does what in every study from now on: the orchestrator leads, answers in chats, and searches the literature; the writer writes the paper and edits its language; the order says who does all other work, the first one first and the next when its usage runs out. What you leave out stays. For one piece of work only, use switch_model.",
    input: { orchestrator: model, writer: model, order: { type: "array", items: model } },
    do: async ({ orchestrator, writer, order }) => {
      if (!orchestrator && !writer && !order?.length) throw new Error("Name at least one.");
      const [lead, writes, ...pool] = await Promise.all([orchestrator, writer, ...(order ?? [])].map((each) => each && readyModel(each)));
      await change({
        ...(lead ? { workflowOrchestratorModel: lead } : {}),
        ...(writes ? { workflowWriterModel: writes } : {}),
        ...(pool.length > 0 ? { autoRoutePool: pool } : {}),
      });
      const saved = await settings();
      return { orchestrator: named(saved.workflowOrchestratorModel), writer: named(saved.workflowWriterModel), order: (saved.autoRoutePool ?? []).map(named) };
    },
  },
  read_settings: {
    about: "Any settings of the app, by their keys. Without keys, the names of all.",
    input: { keys: { type: "array", items: { type: "string" } } },
    hints: READ,
    do: async ({ keys }) => {
      const saved = await settings();
      return keys?.length ? Object.fromEntries(keys.map((key) => [key, saved[key] ?? null])) : Object.keys(saved);
    },
  },
  change_settings: {
    about: "Changes any setting of the app. Read it first, and send it back in the same form. The app refuses a wrong form. Use set_models and connect_tool for models and tools.",
    input: { changes: { type: "object", description: "The keys to change, with their new values.", additionalProperties: true } },
    needs: ["changes"],
    hints: RISKY,
    do: async ({ changes }) => {
      const saved = await change(changes);
      return Object.fromEntries(Object.keys(changes).map((key) => [key, saved[key] ?? null]));
    },
  },

  list_studies: {
    about: "All studies, newest first, and what each asks the person.",
    hints: READ,
    do: async () =>
      (await overview()).map(({ question, ...study }) => ({ run: study.runId, title: study.title, status: statusOf({ question, ...study }), started: study.startedAt, ended: study.endedAt, ...(question ? { asks: question.request?.title } : {}) })),
  },
  start_study: {
    about: "Starts the research of a folder. The folder holds a research plan (.md, .txt, .tex, .docx, or .pdf), and its data or code if there is any; give the plan here to have it written there. It costs hours and usage of the agents, so the person must want it.",
    input: {
      folder: { type: "string", description: "The whole path. It is made when it is not there." },
      plan: { type: "string", description: "The research plan in Markdown: the question, hypotheses, data, methods, and limits such as time, budget, or pages. Saved as plan.md; never over a plan that is there." },
      language: { type: "string", description: "The language of the paper. English by default." },
      compute: { type: "string", enum: ["local", "colab", "ssh"], description: "Where experiments run. This computer by default." },
      ssh_command: { type: "array", items: { type: "string" }, description: 'Only for ssh, in parts: ["ssh", "-p", "22", "root@host"].' },
      ssh_folder: { type: "string", description: "Only for ssh: the folder there." },
      ask_at_checkpoints: { type: "boolean", description: "false lets the study decide everything itself. true by default." },
      max_rounds: { type: "number", description: "The most rounds of additional experiments." },
    },
    needs: ["folder"],
    do: async ({ folder, plan, language, compute = "local", ssh_command, ssh_folder, ask_at_checkpoints, max_rounds }) => {
      if (!isAbsolute(folder)) throw new Error("Give the whole path of the folder.");
      if (compute === "ssh" && !(ssh_command?.length && ssh_folder)) throw new Error("ssh needs ssh_command and ssh_folder.");
      const project = resolve(folder);
      if (plan) {
        if (existsSync(join(project, "plan.md"))) throw new Error("There is a plan.md in this folder already. Leave plan out to use it, or agree with the person on another folder.");
        mkdirSync(project, { recursive: true });
        writeFileSync(join(project, "plan.md"), `${plan.trim()}\n`);
      }
      const more = {
        compute: compute === "ssh" ? { kind: "ssh", command: ssh_command, dir: ssh_folder } : { kind: compute },
        ...(ask_at_checkpoints === undefined ? {} : { checkpoints: ask_at_checkpoints }), ...(max_rounds === undefined ? {} : { maxRounds: max_rounds }),
      };
      return control("start", project, language ?? "", JSON.stringify(more));
    },
  },
  study_status: {
    about: "How one study stands: its stage, the full text of what it asks with the choices, its folder, and its documents, which read_file shows.",
    input: { run },
    needs: ["run"],
    hints: READ,
    do: async ({ run: id }) => {
      const [text, { folder, found, steps, at }] = await Promise.all([control("status", id), detail(id)]);
      const experiments = new Map(steps.flatMap(({ name, status }) => /^run\/([^/]+)\//.exec(name) ? [[/^run\/([^/]+)\//.exec(name)[1], status]] : []));
      const documents = folder === null ? [] : Object.entries(DOCUMENTS).filter(([, path]) => existsSync(join(folder, path)));
      return `${text}\n\n${JSON.stringify({ folder, at_work_on: at, paused_because: found.status === "paused" ? (steps.findLast(({ status }) => status === "failed")?.detail ?? null) : null, experiments_begun: experiments.size, documents: Object.fromEntries(documents) }, null, 2)}`;
    },
  },
  wait_for_study: {
    about: "Waits until a study asks something, pauses, ends, or goes on to another step, and says how it stands. Call it again to go on waiting.",
    input: { run, wait_seconds: wait(300, 50), only_when_needed: { type: "boolean", description: "true returns only when the study needs someone or has ended." } },
    needs: ["run"],
    hints: READ,
    do: async ({ run: id, wait_seconds, only_when_needed }) => {
      let before = null;
      const changed = await until(seconds(wait_seconds, 300, 50), async () => {
        const { runs, questions } = await call("workflows.subscribe");
        const found = runs.find(({ runId }) => runId === id);
        if (!found) throw new Error(`There is no study ${id}.`);
        if (questions.some(({ runId }) => runId === id) || found.status === "paused" || found.endedAt) return true;
        if (only_when_needed) return false;
        // A running experiment is looked at again and again, which is no news.
        const now = (await detail(id)).at.map((name) => name.replace(/\/(?:look|wait)\/\d+$/, "")).join();
        const moved = before !== null && now !== before;
        before = now;
        return moved;
      });
      return `${changed ? "" : "Nothing new yet.\n"}${await control("status", id)}`;
    },
  },
  answer_study: {
    about: "Answers the open question of a study with one of its choices. To change something, choose Revise and say in reason exactly what. The decision is the person's, unless they left it to you.",
    input: { run, choice: { type: "string" }, reason: { type: "string" } },
    needs: ["run", "choice"],
    do: ({ run: id, choice, reason }) => control("answer", id, choice, ...(reason ? [reason] : [])),
  },
  resume_study: { about: "Goes on with a paused study, trying again what failed.", input: { run }, needs: ["run"], do: ({ run: id }) => control("resume", id) },
  cancel_study: {
    about: "Ends a study for good. Its files stay.",
    input: { run, reason: { type: "string" } },
    needs: ["run", "reason"],
    hints: RISKY,
    do: ({ run: id, reason }) => control("cancel", id, reason),
  },
  organize_study: {
    about: "Renames a study, pins it on top, marks it as settled, or takes it out of the list (its files stay). What you leave out stays.",
    input: { run, title: { type: "string" }, pinned: { type: "boolean" }, settled: { type: "boolean" }, removed: { type: "boolean" } },
    needs: ["run"],
    do: async ({ run: id, ...wanted }) => {
      const entry = { ...(await settings()).workflowRunEntries[id], ...wanted };
      const saved = await change({ workflowRunEntries: { [id]: entry } });
      return saved.workflowRunEntries[id] ?? {};
    },
  },

  message_orchestrator: {
    about: "Tells the Orchestrator of a study what the person wants, or asks it something. It knows the whole study, gives the work to its workers, and checks it. It answers in its chat in the app.",
    input: { run, message: { type: "string" }, new_chat: { type: "boolean", description: "Begin a chat of its own instead of going on with the last one." }, model },
    needs: ["run", "message"],
    do: ask,
  },
  message_worker: {
    about: "Writes directly to the agent of a stage, in its own thread. It reads it after its turn, or at once with interrupt. What it has to hand in for the study stays the same.",
    input: { run, stage, message: { type: "string" }, interrupt: { type: "boolean", description: "Stop what it does now." } },
    needs: ["run", "stage", "message"],
    do: async ({ run: id, stage: part, message, interrupt }) => {
      app(["thread", "send", threadOf(await detail(id), part), "-", ...(interrupt ? ["--restart"] : [])], message);
      return `The agent of ${part} has it. Read its answer with read_chat (who: "${part}").`;
    },
  },
  read_chat: {
    about: "The last messages of the Orchestrator of a study or of the agent of a stage, and whether it is still at work. With wait_seconds, waits until it has finished.",
    input: {
      run, who: { type: "string", enum: ["orchestrator", ...STAGES] },
      messages: { type: "number", description: "How many, 4 by default." }, wait_seconds: wait(300, 1),
    },
    needs: ["run", "who"],
    hints: READ,
    do: async ({ run: id, who, messages = 4, wait_seconds }) => {
      const thread = who === "orchestrator" ? chatsOf((await settings()).workflowRunEntries[id])[0] : threadOf(await detail(id), who);
      if (!thread) throw new Error("This study has no chat with its Orchestrator yet.");
      const read = () => app(["thread", "show", thread, "--messages", String(messages)]);
      const busy = ({ thread: found }) => ["running", "queued", "starting", "preparing"].includes(found.status);
      let now = read();
      if (busy(now) && wait_seconds) await until(seconds(wait_seconds, 300, 1), async () => !busy((now = read())));
      return {
        status: now.thread.status, model: `${now.thread.providerInstanceId}/${now.thread.model}`,
        messages: now.messages.map(({ role, text }) => ({ from: role, text: text.length > 6_000 ? `${text.slice(0, 1_500)}\n[…]\n${text.slice(-4_500)}` : text })), ...(now.error ? { error: now.error } : {}),
      };
    },
  },
  give_work: {
    about: "Adds a piece of work to a study under a stage, where it shows with its title. In a study at work, the agent of that stage does it at its turn; after the end, at once. new_agent gives it to an agent of its own, which at work may only read the study's files.",
    input: { run, stage, title: { type: "string", description: "Short, in the person's language." }, instructions: { type: "string" }, new_agent: { type: "boolean" }, model: { ...model, description: `Only with new_agent. ${model.description}` } },
    needs: ["run", "stage", "title", "instructions"],
    do: async ({ run: id, stage: part, title, instructions, new_agent, model: taker }) => {
      const { found } = await detail(id);
      return new_agent ? control("tell", id, part, title, instructions, "new", ...(taker ? [taker] : []))
        : control(found.endedAt ? "tell" : "insert", id, part, title, instructions);
    },
  },
  switch_model: {
    about: "Lets another model take over the agent of a stage, in the same thread: at once when it is at work, and it may write everything again.",
    input: { run, stage, model, title: { type: "string", description: "Short, in the person's language." }, instructions: { type: "string" } },
    needs: ["run", "stage", "model", "title", "instructions"],
    do: ({ run: id, stage: part, model: taker, title, instructions }) => control("switch", id, part, taker, title, instructions),
  },
  list_work: {
    about: "The pieces of work that were added to a study, or with task the answer of one.",
    input: { run, task: { type: "string", description: "Such as task-2. Waits up to 100 seconds for it." } },
    needs: ["run"],
    hints: READ,
    do: ({ run: id, task }) => (task ? control("wait", id, task) : control("tasks", id)),
  },
  read_file: {
    about: "A file of a study, or what a folder in it holds. Pictures come as pictures: figures are in paper/figures, and the pages of the paper in .research/preview.",
    input: { run, path: { type: "string", description: "From the folder of the study, such as .research/STATE.md. The folder itself by default." }, from_line: { type: "number" } },
    needs: ["run"],
    hints: READ,
    do: async ({ run: id, path = ".", from_line = 1 }) => {
      const folder = await folderOf(id);
      const file = resolve(folder, path);
      const inside = relative(folder, file);
      if (inside.startsWith("..") || isAbsolute(inside)) throw new Error("This is outside the folder of the study.");
      if (statSync(file).isDirectory()) return readdirSync(file, { withFileTypes: true }).map((entry) => `${entry.name}${entry.isDirectory() ? "/" : ""}`).join("\n");
      const picture = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" }[extname(file).toLowerCase()];
      if (picture) return [{ type: "image", data: readFileSync(file).toString("base64"), mimeType: picture }];
      if (extname(file).toLowerCase() === ".pdf") return `${file} is a PDF. Its pages are pictures in .research/preview.`;
      const lines = readFileSync(file, "utf8").split("\n").slice(from_line - 1);
      let size = 0;
      const shown = lines.filter((line) => (size += line.length + 1) <= 40_000);
      // A log with a progress bar can be one line that is longer than all that fits.
      if (shown.length === 0 && lines.length > 0) return `${lines[0].slice(0, 40_000)}\n[Line ${from_line} is cut here. The next one is line ${from_line + 1}.]`;
      return `${shown.join("\n")}${shown.length < lines.length ? `\n[It goes on at line ${from_line + shown.length}.]` : ""}`;
    },
  },
  check_paper: {
    about: "What a program notices in the paper of a study, and its argument by the first sentence of each paragraph.",
    input: { run }, needs: ["run"], hints: READ,
    do: ({ run: id }) => control("check-paper", id),
  },
  writing_guide: { about: "How a paper is planned and written here. Read it before you ask for changes to one.", hints: READ, do: () => control("writing") },
  show_study: {
    about: "Opens a study in the person's browser.",
    input: { run, tab: { type: "string", enum: ["chat", "progress", "experiments", "paper", "documents"] } },
    needs: ["run"],
    do: async ({ run: id, tab }) => {
      const address = `${url}/research?run=${encodeURIComponent(id)}${tab && tab !== "chat" ? `&tab=${tab}` : ""}`;
      openUrl(address);
      return address;
    },
  },
};

export const TOOLS = Object.entries(ACTIONS).map(([name, { about, input = {}, needs = [], hints = {} }]) => ({
  name, description: about, inputSchema: { type: "object", properties: input, required: needs, additionalProperties: false }, annotations: { openWorldHint: false, ...hints },
}));

/** Does what a tool does, and gives its answer in the parts that MCP knows. */
export async function use(name, input = {}) {
  const action = ACTIONS[name];
  if (!action) throw new Error(`There is no tool ${name}. There are: ${Object.keys(ACTIONS).join(", ")}.`);
  const missing = (action.needs ?? []).filter((key) => input[key] === undefined || input[key] === "");
  if (missing.length > 0) throw new Error(`${name} needs ${missing.join(", ")}.`);
  const unknown = Object.keys(input).filter((key) => !(key in (action.input ?? {})));
  if (unknown.length > 0) throw new Error(`${name} does not know ${unknown.join(", ")}.`);
  for (const [key, { enum: choices }] of Object.entries(action.input ?? {}))
    if (choices && input[key] !== undefined && !choices.includes(input[key])) throw new Error(`${key} is one of: ${choices.join(", ")}.`);
  const answer = await action.do(input);
  if (Array.isArray(answer) && answer[0]?.type === "image") return answer;
  return [{ type: "text", text: typeof answer === "string" ? answer : JSON.stringify(answer, null, 2) }];
}

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const METHODS = {
  initialize: ({ protocolVersion }) => ({
    protocolVersion: VERSIONS.includes(protocolVersion) ? protocolVersion : VERSIONS[0],
    capabilities: { tools: {} }, serverInfo: { name: "research-orchestrator", title: "Research Orchestrator", version: "1" }, instructions: GUIDE,
  }),
  ping: () => ({}),
  "tools/list": () => ({ tools: TOOLS }),
  "tools/call": async ({ name, arguments: input }) => {
    try {
      return { content: await use(name, input ?? {}) };
    } catch (error) {
      // The agent reads why, and can do something about it.
      return { content: [{ type: "text", text: error.message }], isError: true };
    }
  },
};

/** Answers one agent over its standard input and output, until it closes them. */
export async function serve() {
  const say = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const open = new Set();
  for await (const line of createInterface({ input: process.stdin })) {
    if (line.trim() === "") continue;
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      say({ id: null, error: { code: -32700, message: "This is not JSON." } });
      continue;
    }
    const { id, method, params } = request;
    // A notification wants no answer.
    if (id === undefined || method === undefined) continue;
    const answer = METHODS[method];
    if (!answer) say({ id, error: { code: -32601, message: `There is no method ${method}.` } });
    else {
      const work = (async () => say({ id, result: await answer(params ?? {}) }))().finally(() => open.delete(work));
      open.add(work);
    }
  }
  await Promise.all(open);
}

if (import.meta.main) await serve();
