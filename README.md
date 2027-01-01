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
5. **Paper**: the literature is reviewed, and the paper is planned as a story with one question and one answer. *You approve.* Then it is written in LaTeX and PDF, checked by the program, criticized by three other models, and edited. *You approve.*

## The whole flow

A program, not an agent, leads the study. It starts one agent for each piece of work, runs the experiments, checks what can be counted, and keeps the shared memory in `.research/STATE.md`. So a study goes on after a restart, a usage limit, or an agent that fails. Yellow boxes wait for you, and green ones are checks by the program.

```mermaid
flowchart TD
  folder([Folder with the research plan and data]) --> assess[Evaluate the plan, look at the data]
  assess -->|something is missing| inputs{{You add it}} --> assess
  assess --> design[Design: hypotheses, metrics, decision rules, experiments]
  design --> rd[Review by another provider] --> ad{{You approve the design}}
  ad --> code[Code in three parts: data, methods, pipeline. Each is reviewed]
  code --> pilot[Pilot runs]
  pilot -->|the plan asks for a better method| search[Up to 8 ideas, one at a time. The program ranks them]
  search --> pa
  pilot --> pa[Analysis of the pilot]
  pa --> am{{You approve the main experiments}}
  am --> main[Main experiments]
  main --> an{Is this enough for a paper?}
  an -->|a gap can be closed, at most 3 rounds| more[Supporting experiments] --> an
  an --> further[Another provider proposes up to 4 further analyses]
  further --> final[Final analysis and figures]
  final --> num[/Every number and figure is compared with the result files/]
  num --> lit[Literature review and references]
  lit --> plan[Plan of the paper] --> ap{{You approve the story}}
  ap --> paper[The paper: see below] --> done{{You approve the paper}} --> pdf([paper/main.pdf])
  classDef you fill:#fde68a,stroke:#b45309,color:#111
  classDef check fill:#bbf7d0,stroke:#15803d,color:#111
  class inputs,ad,am,ap,done you
  class num check
```

| Step | What happens | Who |
| --- | --- | --- |
| Evaluate the plan | Is the question clear, is the data there and readable, what is missing? Nothing is invented to fill a gap | first model of the order |
| Design | Hypotheses, metrics, tests, and what each outcome would mean are fixed before any result exists | a new agent |
| Code | Data, methods, and pipeline are written and reviewed one after the other. When code changes later, the change is reviewed, and the experiments it affects run again | one agent for all three parts, reviewed by others |
| Experiments | The program starts each run, with a time limit. One that fails goes to an agent to repair, with the end of its log | program |
| Analysis | After each round an agent judges whether the results carry a paper: what is the strongest answer, what would a critical reviewer miss, and which single experiment would close that gap | analyst |
| Further analyses | Fresh eyes on the finished runs: what explains the results, and how far do they hold? | another provider |
| Literature | The closest earlier work, what this study adds to it, and the source of every dataset, model, metric, and test. Only works that were opened are cited | the **Orchestrator** model |

**Review.** After each of these steps a model of another provider checks the work against the files, not against what its author says. The author repairs what blocks, at most twice, and what is still open then is shown to you. The providers take turns. When none is available, an agent reviews its own work, and the Progress tab says so. When a provider fails or blocks a piece of work, such as with its content filter, another one tries it next. When that fails too, the study rests and tries again by itself after 5, 20, and 80 minutes, each time with other providers in turn. Only then it waits for you. An agent you stop yourself stays stopped.

### From results to a paper

An agent that is asked to "write the paper" lists what it did, in the order it did it. That is a report of experiments. So the paper gets a plan of its own first, and is written from that plan instead of from the experiments.

```mermaid
flowchart TD
  results([Final analysis, literature, figures]) --> stories[Find at least three stories the results can carry]
  stories --> choose[Choose the most interesting one that the evidence fully supports]
  choose --> plan["Plan: question and why it matters, gap, main answer, contributions, findings with their limits, figures and tables"]
  plan --> review[Another provider: does it claim too much, is the gap real, is there a better story?]
  review --> you1{{You approve it, or ask for another story}}
  you1 --> outline[Outline: one message for each section and paragraph]
  outline --> draft[Draft, section by section, and its figures]
  draft --> checks[/Numbers, figures, references, names from the code, and whether it compiles/]
  checks -->|found something| draft
  checks --> reviewer[A reviewer reads the source and looks at every page as an image]
  reviewer --> council
  subgraph council [Council of three critics]
    direction LR
    evidence[Evidence] ~~~ visuals[Figures and layout] ~~~ story[Story and reader]
  end
  council --> cross[They test each other's criticism without knowing whose it is]
  cross -->|all but what both others refute| fix[The writer answers it, and they look again, at most twice]
  fix --> language[The writer's model edits the language: how it is said, not what it says]
  language --> compare[Another agent compares it with the draft before, and lost content comes back]
  compare --> you2{{You approve it, or ask for changes}}
  classDef you fill:#fde68a,stroke:#b45309,color:#111
  classDef check fill:#bbf7d0,stroke:#15803d,color:#111
  class you1,you2 you
  class checks check
```

**1. The plan** is at most two pages in `.research/paper-plan.md`. It is the last cheap moment to change the paper, and you see it with the stories that were not chosen.

| Part of the plan | What it has to hold |
| --- | --- |
| Question | The one question the paper answers, for whom it matters, and what goes wrong without an answer |
| Gap | What the closest earlier work leaves open, by name |
| Main answer | One or two sentences in plain words that someone could dispute, with at most one number |
| Contributions | Two to four, each shown by the results. "We ran experiments" is none |
| Findings | Three to five, the most important first, each with its evidence and its limit |
| Figures and tables | Each serves one finding. The rest goes to the appendix |

A negative result can be the story, when it teaches something. What was not fixed in advance stays exploratory, and a result that speaks against the answer belongs in the paper.

**2. The writing guide** goes to the writer, the reviewers, and the Orchestrator. Read all of it in [`writing.ts`](workflows/research/writing.ts), or run `research-app writing`. In short:

- One question and one answer hold title, abstract, introduction, results, and conclusion together.
- The abstract has at most 200 words and two or three numbers.
- Related work goes by theme, results go by finding, and each heading in the results states its finding.
- Each paragraph has one message, in its first sentence. These sentences alone must form the argument.
- Methods are called by what they do, never "Condition B" or "H1".
- No code font and no names of files, variables, settings, or repository addresses: "the INDOMEME dataset", not `aiatums/INDOMEME`. The appendix may have one table for reproduction.
- Every weakness that could change the answer is named.

**3. The program checks** what an agent should not be trusted with, and sends it back to the writer:

- Every result in the text is a macro that is filled from a result file. Agents type no result.
- Every figure names the script that draws it and the data it shows.
- Every reference is looked up in Crossref or arXiv: does it exist, is the title right, was it retracted?
- Names from the code are found in the main text, and outside the one table in the appendix.
- The paper compiles, without an undefined citation or reference.

The reviewers also get hints that need judgement: an abstract that is too long, numbers typed by hand, labels of the plan, filler, lines that run into the margin, and the paper reduced to its headings and first sentences.

**4. The council** is three critics on models other than the writer's. Each judges alone on one side. Then each tests the problems of the others against the source. A problem is dropped only when both others refute it, so one critic alone cannot silence another. You see how many of the three would accept the paper, and what they still doubt.

**Who writes.** In Settings > Research you choose the **Orchestrator**, which leads the literature review and answers you, and the **Paper writer**, which writes the paper and edits its language. When the writer's provider stops in the middle, another one finishes the draft, and the writer's model still gets the last word on the language.

What the checks cannot tell is whether the question is worth asking, whether the method fits it, and whether a cited paper says what the text claims in every detail. Read the paper, and open the references it depends on.

## What is in this repo

| Location | Contents |
| --- | --- |
| `workflows/research.ts` | Coordinator: the order of stages, the agents' tasks, and the approval points |
| `workflows/research/` | Memory, experiments, number and citation checks, and their tests |
| `t3code/` | T3 Code with the Research page and auto route |
| `Open-Windows.bat`, `Open-Mac.command`, `Open-Linux.sh` | Open the app |
| `bundled/` | Node, uv, and Tectonic for Windows, Mac, and Linux, so that nothing has to be installed first |
| `scripts/` | Opening and updating the app, the command `research-app`, the MCP server for other agents, and tools for development: check, update T3 Code, make zips |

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

`flow.test.ts` runs the whole workflow with scripted agents, without using any quota. `scripts/mcp.test.ts` speaks to the MCP server as another agent does.

A small study has run from plan to paper with Claude Haiku 5.5 and GPT-6-Luna, with its experiments on a Mac. Two larger studies with Claude, GPT, and Gemini followed on Windows. They used Undermind, the further analyses, the council, and the comparison of drafts, and another model took over when a quota ran out in the middle of a paper. Not yet tested against the real services: experiments that the app itself runs on Colab and RunPod. The search for a better method has run only with scripted agents, and so has trying again after a provider failed twice. The T3 Code mobile app has no research page yet.

## What comes from other projects

Written anew for this workflow; no code was copied.

- [AI Scientist v3](https://github.com/SakanaAI/AI-Scientist-v3) by Sakana AI: comparing several stories before one is written, a paper that is not a diary of the experiments, the search for a better method, repeating and taking apart the winner, further analyses of finished runs, and the record of where each figure comes from.
- [LLM Council](https://github.com/karpathy/llm-council): critics who judge alone, then each other's work without names.
- [PaperOrchestra](https://github.com/Ar9av/PaperOrchestra): what each section of a paper is for, one message for each paragraph, the check for retracted papers, the hints about the paper's source, the reviewer who attacks the main claim, and comparing drafts. Its advice not to admit technical weaknesses was left out on purpose.
- [Research-Paper-Writing-Skills](https://github.com/Master-cai/Research-Paper-Writing-Skills): ideas for the structure of the writing guide.
- The plan of the paper follows the advice of a university lecturer who read the first papers of this workflow and found them closer to reports of experiments.

## License

T3 Code is MIT licensed; see `t3code/LICENSE`.
