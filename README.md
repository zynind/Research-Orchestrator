# Research Orchestrator

Automated research from a research plan to a paper in PDF, built on [T3 Code](https://github.com/pingdotgg/t3code). The input is one folder that holds a research plan. Several agents (Claude, GPT, Gemini) design the study, write the code, run the experiments, analyze the results, and write the paper, and they review each other's work.

The agents use their official CLIs (Claude Code, Codex, Antigravity) with your subscriptions, at no API cost.

New here? Read the [**docs**](https://zynind.github.io/Research-Orchestrator/docs/): install, start a study, follow it, and solve problems.

## Download and open

1. Download the zip for your computer:
   - [**Windows**](https://github.com/zynind/Research-Orchestrator/releases/download/newest/Research-Orchestrator-win-x64.zip)
   - [**Mac with an Apple chip**](https://github.com/zynind/Research-Orchestrator/releases/download/newest/Research-Orchestrator-mac-arm64.zip) (M1 or later)
   - [**Mac with an Intel chip**](https://github.com/zynind/Research-Orchestrator/releases/download/newest/Research-Orchestrator-mac-x64.zip)
   - [**Linux**](https://github.com/zynind/Research-Orchestrator/releases/download/newest/Research-Orchestrator-linux-x64.zip) (Intel or AMD)
2. Extract it. On Windows: right-click the zip > **Extract All**.
3. Double-click **Open-Windows** or **Open-Mac**. On Linux: right-click **Open-Linux.sh** > **Run as a Program**. The browser opens by itself.

Nothing else has to be installed. The app finds Claude, Codex, and Gemini on your computer by itself. If you have none yet, its first page installs one and signs you in. Keep the window open while you use the app; close it to stop. When there is a new version, the app says so and installs it with one click.

If your computer blocks it the first time, because the zip is not signed:

- **Windows**: More info > Run anyway
- **Mac**: System Settings > Privacy & Security > Open Anyway, then double-click again

## How it works

1. **Plan**: an agent evaluates the plan and checks the data. If something is missing, the research stops and asks.
2. **Design**: hypotheses, metrics, and decision rules are fixed before any result exists. *You approve.*
3. **Experiments**: a pilot, then the main experiments. *You approve after the pilot.* Agents can propose additional experiments. When your plan asks to find or improve a method, an agent tries up to 8 ideas after the pilot, one at a time. The program picks the best validation score, and new runs then confirm it on the test data.
4. **Analysis**: an agent from another provider proposes up to 4 further analyses of the finished runs. A program, not an agent, checks every number against the result files, and that every figure names its script and its data.
5. **Paper**: the model of the Orchestrator first searches and reads the literature and collects the references. Another then plans the paper: the question and why it matters, the gap, the main answer, the contributions, the findings with their limits, and the figures and tables. It looks for the most interesting story that the results fully support, and a third agent reviews that. *You approve.* Only then the paper is written, in LaTeX and PDF. References are checked against Crossref and arXiv, also for retractions. Names from the code, such as files, variables, and settings, go back to the writer: the paper says what they mean. A reviewer looks at the finished pages and figures. Then a council of three critics on other models judges the paper, each alone and on its own side: the evidence, the figures and layout, and the story. They test each other's criticism without knowing whose it is, the writer has to answer what holds, and they look again. The model of the paper writer then edits the language, also when another one had to take over the writing. Another agent compares the result with the draft before, so that a revision loses nothing. *You approve*, and see how many critics would accept the paper and what they still doubt.

A model from another provider reviews each stage of work when one is available, and the other providers take turns. The Progress tab says when none was. A provider that did not work is checked again before each review and handover, so one you repair or sign in to joins by itself. When a provider fails or blocks a piece of work, such as with its content filter, one from another provider tries it next. The code is written and reviewed in three parts: data, methods, and pipeline. When the code changes after an experiment has run, the change is reviewed too, and the experiments it affects run again.

## What is in this repo

| Location | Contents |
| --- | --- |
| `workflows/research.ts` | Coordinator: the order of stages, the agents' tasks, and the approval points |
| `workflows/research/` | Memory, experiments, number and citation checks, and their tests |
| `t3code/` | T3 Code with the Research page and auto route |
| `Open-Windows.bat`, `Open-Mac.command`, `Open-Linux.sh` | Open the app |
| `bundled/` | Node, uv, and Tectonic for Windows, Mac, and Linux, so that nothing has to be installed first |
| `scripts/` | Tools for development: check, update T3 Code, make zips, start a study from the terminal |

T3 Code's `.repos` folder is left out because it only holds copies of reference code.

## Open it from this repo

Get the code with **Code > Download ZIP** or Git, and double-click `Open-Windows.bat` or `Open-Mac.command` in its folder, or run `./Open-Linux.sh`. The first time it downloads what the build needs and builds the app, which takes a few minutes.

```
git clone -c core.longpaths=true https://github.com/zynind/Research-Orchestrator.git
```

For work on T3 Code itself, run `pnpm install --ignore-scripts` in `t3code`: without that option, T3 Code adds its Git hook to this repo, which rejects every commit.

If your Claude Code points to another service, `scripts/claude-anthropic.json` points it back to Anthropic. In Code mode, use that file in Settings > Providers > Claude, in the launch argument `--settings`.

## Run it

1. Double-click `Open-Windows.bat` or `Open-Mac.command`, or run `./Open-Linux.sh`. The data is in `.t3-dev`, separate from your everyday T3 Code. When `t3code` has a new version, the app is built again by itself. For changes there that are not committed, add `--rebuild` in the terminal. Changes in `workflows` are picked up right away.
2. Sign in to two or more agents in Settings. Research uses all of them: when one runs out of quota, the next one continues the same thread. The order is Claude, Codex, Gemini, after your default model; to choose your own, use Settings > Models. There you also choose who is the **Orchestrator**, which also leads the literature review, and who is the **Paper writer**, which also edits the language; at a usage limit, the order takes over from them too. An account that bills per use, such as an API key, is used only if you add it there yourself. With only one agent, it reviews its own work and research waits for its quota.
3. The web page opens by itself when the app is ready. To open it again, double-click the same file. The first page is **Research**; the usual T3 Code is under **Code** at the bottom left. Enter the research folder, then click **Start research**. On Windows you can also use the terminal: `.\scripts\research.ps1 'D:\my-study'`. The folder needs at least a research plan (`.docx`, `.pdf`, `.md`, `.txt`, or `.tex`).

You are asked to approve at four points: the design, after the pilot, the plan of the paper, and the paper draft. Add `-NoApprovals` to `research.ps1` to skip them.

## The Research page

- **Chat**: the row at the top says whether the study is at work, waits for you, or is finished. The list on the left shows the agents by stage, with the reviewers under the agent whose work they check. The view follows the agent that is working. **Orchestrator** is your one contact for the whole study. It answers questions and does what you ask: change the paper, run another experiment, give work to the other agents, answer an approval, or resume the study. You can paste or drop images and files into the chat, such as a page with a mistake. When you are not content with a model, ask the Orchestrator for another one: it takes over in the same thread, also in the middle of its work, and writes again what you want again. Each chat is kept, with the model you pick; right-click one to delete it. What it has done shows under the agent of that stage, and in Progress. You can also write to any agent at any time; the agent records requests that concern later stages in `.research/instructions.md`.
- **Progress**: a table of time, agent, and activity by stage, with what you and the Orchestrator added later, including usage limits and who took over. The details of every step are below it.
- **Experiments**: status, duration, and results. Open a row for all its numbers and the end of its log.
- **Paper** and **Documents**: the paper's PDF, which is shown anew when an agent builds it again, and the shared memory, plan evaluation, design, ideas tried, literature, and final analysis.
- An approval card has buttons that open the documents it is about. The app tells you when a study needs a decision, pauses, or finishes. For sound and desktop notifications, turn on **Notify me when needed** in the form, or use Settings > Preferences.
- Drag a study in the list to move it. Among the pinned ones, it is pinned too.
- Right-click a research, or use the three-dot button beside its title: pin, snooze, settle, rename, automatic title, open folder, copy path, research again, cancel, and remove from the list. Removing it from the list does not delete the research folder.

In Research mode, Settings shows only what research uses: agents, models, tools, and preferences. All other settings are in Code mode.

The app lets Claude's context grow to 500,000 tokens, or the model's own limit if that is lower, before it is compacted. To change this, use **Auto-compact after** in Code mode, under Settings > Providers > Claude. Codex and Gemini use the limits of their models.

Use one folder for one study. Memory, results, and the paper are stored per folder. Researching again in the same folder moves the old memory, results, and paper to `.research/archive`.

Cancelling a research also stops its running experiments.

## Control it from Claude Code, Codex, or Antigravity

You can leave the app to the agent you already talk to. In Settings, under Tools, click **Connect** next to "Control from your agents", or run `tools/research-app connect`, and start the agent again. Then tell it what you want, for example: "Research the plan in D:\thesis, let Opus lead and Gemini write, and ask me before the main experiments."

You talk to your agent, it directs the Orchestrator of the study, and the Orchestrator directs the workers. Everything shows in the app, where you can still write to each of them yourself. Over MCP the agent can do what you can do in the app:

- **The app**: open, close, restart, and update it, and see what is ready
- **Accounts and tools**: install agents and sign in, connect Undermind and Google Colab. You finish a sign-in in the browser
- **Models**: choose the Orchestrator, the paper writer, and the order of the others, or put another model on one piece of work
- **Studies**: write the plan, start, follow, answer, revise, resume, cancel, rename, pin, and remove from the list
- **Agents**: message the Orchestrator or a worker, read their answers, and give extra work
- **Results**: read the documents, the figures, and the pages of the paper
- **Everything else**: read and change any setting

Any other MCP client works too: its command is `tools/node` with `scripts/mcp.mjs`. In a terminal, `tools/research-app use` lists the same tools. An agent that can control the app can also spend the usage of your accounts and run commands through it, so connect only agents you trust.

## Results in the research folder

| Location | Contents |
| --- | --- |
| `.research/STATE.md` | Shared memory: what is done, decisions, next steps |
| `.research/instructions.md` | Your requests to the agents |
| `.research/tasks.json` | What the Orchestrator added |
| `.research/assessment.md` | Evaluation of your plan |
| `.research/plan.md` | Experiment design |
| `.research/runs/<id>/` | Log, `metrics.json`, and predictions of each experiment |
| `.research/code/<version>/` | The code each experiment used |
| `.research/ideas.md` | The ideas a search tried, with their scores |
| `.research/literature.md` | What the literature search found |
| `.research/paper-plan.md` | The story the paper tells |
| `.research/analysis/` | Analysis, and the numbers and figures checked against the result files |
| `.research/drafts/<version>/` | The paper before and after each review |
| `paper/main.pdf` | Paper |

Internet Download Manager takes over PDFs, which leaves the Paper tab empty. Exclude `127.0.0.1` in IDM: Options > File types > the list of sites that are not downloaded automatically. Closing IDM is not enough because `IDMIntegrator64.exe` keeps running.

## Where experiments run

- Local: the default.
- RunPod: create a Pod, then choose **RunPod or SSH** in the form, or pass `-Compute '{"kind":"ssh","command":["ssh","-p","PORT","root@IP"],"dir":"/workspace/research"}'` in the terminal. The app checks the connection and the machine before the research starts. Shut the Pod down yourself afterwards.
- Colab: choose **Google Colab** in the form, then click **Add server** once; the Colab MCP server is installed for all agents. In the terminal: `-Compute '{"kind":"colab"}'`. When the experiments start, the agent opens a notebook in this computer's browser and you need to sign in to your Google account.

## Undermind

```
claude mcp add --transport http undermind https://mcp.undermind.ai/mcp
claude mcp login undermind
codex mcp add undermind --url https://mcp.undermind.ai/mcp --oauth-client-id codex
codex mcp login undermind
```

Without Undermind, the agents use web search.

## Make a release

```
git tag 2027-01-01
git push origin 2027-01-01
```

The tag is the date; a second release that day ends in `.2`. GitHub then builds the zips, opens each on a clean computer, and publishes them when that works. A newer tag stops a release that is not published yet. To make a zip here: `node scripts/package.ts`; it lands in `release/`. Never share this folder itself: `.t3-dev` holds your credentials. The zips keep their data in `~/.research-orchestrator`.

## Update T3 Code

```
node scripts/upstream.ts update
```

Run `node scripts/bundle.mjs` afterwards when T3 Code asks for a newer Node. The update merges the newest T3 Code into `t3code/` without committing, and names the files where both sides changed the same lines. `scripts/upstream.json` lists the T3 Code files that Research has to edit; all its other code is in files of its own. `node scripts/upstream.ts check` fails when any other T3 Code file differs, so that Research and T3 Code stay apart.

## Tests

```
node scripts/check.ts
```

This checks what changed since `origin/main`. GitHub runs it for every push and pull request. For the research workflow alone:

```
node --test workflows/research/lib.test.ts workflows/research/flow.test.ts
```

`flow.test.ts` runs the whole workflow with scripted agents, without using any quota.

A small study has run from plan to paper with Claude Haiku 5.5 and GPT-6-Luna, with its experiments on a Mac. Not yet tested against the real services: experiments on Colab and RunPod, Undermind search, and switching models when a quota really runs out. The search for a better method, the further analyses, the comparison of drafts, and the council have run only with scripted agents. The T3 Code mobile app has no research page yet.

## What comes from other projects

Written anew for this workflow; no code was copied.

- [AI Scientist v3](https://github.com/SakanaAI/AI-Scientist-v3): the search for a better method, repeating and taking apart the winner, further analyses of finished runs, and the record of where each figure comes from.
- [LLM Council](https://github.com/karpathy/llm-council): critics who judge alone, then each other's work without names.
- [PaperOrchestra](https://github.com/Ar9av/PaperOrchestra): the check for retracted papers, the hints about the paper's source, the reviewer who attacks the main claim, and comparing drafts.

## License

T3 Code is MIT licensed; see `t3code/LICENSE`.
