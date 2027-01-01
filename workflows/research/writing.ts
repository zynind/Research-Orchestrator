// How a paper is planned and written. The workflow gives it to its agents, and research-app to the Orchestrator.
// Ideas from PaperOrchestra (MIT), Research-Paper-Writing-Skills (MIT), and AI-Scientist-v3 (Apache-2.0).

/** Finds what the results can tell a reader, before anyone writes. */
export const PLAN_PAPER = {
  goal: `Plan the paper of this study before anyone writes it. Read .research/analysis/final.md, .research/analysis/results.json, .research/literature.md, .research/plan.md, and the figures in paper/figures/. The experiments are over; the paper must not become a report of them. A reader wants one question, why it matters, and its answer.

First find at least three stories these results can carry: what would a researcher in this field, who does not know the study, find most interesting or useful? Look at the surprising results, at what the negative ones rule out, and at what the literature got wrong or left open, not only at the hypotheses. Choose the most interesting one that the evidence fully supports, and put the others in alternatives, each in one sentence with why it is weaker.`,
  output: `Write .research/paper-plan.md, at most two pages in plain words, with these parts, and submit the same content:
- question: the one question the paper answers, and whyItMatters: for whom, and what goes wrong without an answer
- gap: what the closest earlier work leaves open, by name from .research/literature.md
- answer: the main answer or solution in one or two sentences of plain words, with at most one number. It is a claim someone could dispute, not a list of scores
- contributions: two to four, each something the results show or the study makes available, none of them "we ran experiments"
- findings: three to five, the most important first. Each is a statement a reader can remember, with its evidence (the numbers and their source) and its limit (where it may not hold)
- exhibits: the figures and tables of the main text, each for one finding. Say which exist and which must be drawn. What serves no finding goes to the appendix
- title: it names the question or the answer, not the procedure`,
  rules: `- Stay honest. The story chooses what comes first, not what is true: a result that speaks against the answer belongs in the findings or their limits. What .research/plan.md did not fix in advance stays exploratory, and an inconclusive result is not called an absence of an effect.
- A negative result can be the story: say what it teaches, not that a hypothesis was not supported.
- Name methods and conditions by what they do, never by their labels in the code or the plan, such as "condition B" or "H1".
- Run no experiment, and change nothing but .research/paper-plan.md.`,
};

/** Asked after each round of experiments, while missing evidence can still be produced. */
export const ENOUGH = `Judge in paper whether this is enough for a paper that a researcher outside the study wants to read:
- story: the strongest answer the results support now, in one or two plain sentences. A clear negative result can be one
- enough: whether a critical reviewer would accept that answer on this evidence. Look for a missing explanation of why it happens, a part never left out, a strong or simple baseline never tried, a rival explanation not ruled out, too few seeds, or a claim resting on one dataset or model. Compare it with the closest earlier work, and search for that when you do not know it
- missing: each gap that remains, with the one experiment that would close it and its cost. Empty when nothing important is missing

When a gap weakens the answer and its experiment is feasible within the limits of the plan, decide add_experiments with the few supporting experiments that matter most. Fix before each run what outcome would support the answer and what would contradict it, write both in its purpose, and report either. An experiment is there to test or explain the answer, never to repeat a test until it turns out well, and it is exploratory unless the plan has it. Do not add one that would not change what the paper can say. What cannot be closed stays in missing, and the paper names it as a limit.`;

/** How to write a paper that a reader outside the study wants to read. */
export const WRITING = `Write a paper, not a report of the experiments. One question and one answer hold it together, and the title, abstract, introduction, results, and conclusion all give that same answer.

- Abstract, at most 200 words, in this order: the problem, what stands in the way and why, what this paper does about it, the main finding, what it means. Two or three numbers, each one a reader can judge without the paper. Someone from a neighbouring field understands it.
- Introduction: the problem and whom it concerns; what earlier work leaves open and the cause of that, not only the symptom; the idea of this paper and why it can answer the question; the main finding; the contributions, each with the result that shows it.
- Related work goes by theme, not by paper. Each paragraph says what a group of works does, what it leaves open for this question, and how this study differs. Name the closest work plainly.
- Method: first an overview, with a figure on the first two pages when the idea is not obvious. For each part: what it does, why it is needed, and why this choice. Give what a reader needs to trust the answer, and the rest in the appendix.
- Results go by finding, not by experiment and not in the order things were run. The heading or first sentence of each part states its finding; then come the evidence, how certain it is, and what it means. Compare each effect with one reference throughout. Look for the reason behind the main finding in the errors, the subgroups, or the examples, and say how far the evidence for that reason goes.
- Discussion: what the answer changes for the reader, and where it stops to hold. It does not repeat the results.
- Limitations: what bounds the answer, and every weakness of the study that could change it. Do not hide one.
- Conclusion: the answer, its strongest evidence, and the next question it opens.

- Each paragraph has one message, and its first sentence states it. Read only the first sentences of all paragraphs in order: they must form the argument. Reorder or cut what does not.
- One name for each thing, from the abstract to the end. Call methods and conditions by what they do. Labels of the plan or the code, such as "condition B", "C1", "H2", or run names, and verdicts on hypotheses stay out of the main text.
- A paper is not documentation of a program. The main text has no code font at all, and no name of a file, folder, column, variable, function, or setting, no hash, and no package version: say what it is or does. Write "the CSV release of the dataset", not raw_data.zip; "logarithmic term-frequency scaling", not sublinear_tf=True; "the sentence embedding", not [CLS] after its first mention. Give a dataset or method you made a name a person would say, never one with its version and settings in it. Published models, datasets, software, and websites may be named, as normal words in the normal font with their citation, and by the name people use, not by their address in a repository: "the INDOMEME dataset", not aiatums/INDOMEME; "IndoBERTweet", not indolem/indobertweet-base-uncased. Someone new to the field and an expert both read past a detail that only a programmer needs, so ask of each: does the reader need it here? The appendix may have one table for those who repeat the study, with package versions and the full names of models; files and hashes belong to the documentation of the code. Labels in figures follow the same rule.
- Secondary comparisons, diagnostics, deviations from the plan, and failed runs go to the appendix. When one limits the answer, the limitations name it.
- Each figure and table shows one finding. Its caption says what to see and what the marks mean. Tables use booktabs, arrows for which way is better, and the same number of digits in a column.
- Write plain, specific prose in the active voice. Say what a number means, not only its value. No filler, no praise of the own work, and at most three em dashes.`;

/** For the model the person chose for writing: another one may have taken the paper over. */
export const LANGUAGE = `Edit the language of the paper, which another agent may have written. Read paper/main.tex and the files it includes from start to end, and correct grammar, word choice, idiom, tense, articles, and the flow between sentences, until it reads like a well edited paper of its field by a native writer.
- Change how a sentence says something, never what it says. Every claim stays exactly as strong, and its conditions, hedges, and limits stay.
- Leave numbers, \\res macros, citations, labels, formulas, tables, and quoted text as they are. Do not write paper/refs.bib or paper/numbers.tex.
- Keep one name for each thing, and the names the paper already uses.
- Edit in place, a few paragraphs at a time, and save after each. Leave a good sentence alone.
- When a sentence could mean two things, look up what is true in .research/analysis/final.md. When that does not settle it, leave it and name it in your summary.
- Compile the paper before you submit.`;

/**
 * The critics of the finished paper. Each judges it alone, then they test each other's criticism
 * without knowing whose it is, after Andrej Karpathy's LLM Council.
 */
export const COUNCIL = {
  rules: `The writer and an earlier reviewer think this paper is done. You are one of three critics who do not. Work alone: the others look at other sides of it, and will attack what you say. Your criticism is worth something only when it is specific and true.
- Do not praise, and do not soften. Whoever let a weakness pass has failed the authors: a reader or a reviewer of a conference finds it later.
- Each problem names its place (section, figure, page), what is wrong, how you know, and what would repair it. Look it up in the source, the results, or the cited paper before you write it down. Do not invent a problem to have one.
- "blocking" is what would make a good reviewer reject the paper or a reader misunderstand it. Everything else is "minor". Leave out matters of taste.
- accept says whether you would accept the paper as it is now at a serious venue of its field.
- Change no project file.`,
  critics: {
    evidence: `Your side is the evidence. Read paper/main.tex against .research/analysis/final.md, .research/analysis/results.json, .research/plan.md, and the code. Attack the main claim as its strongest opponent: a rival explanation, a baseline with less tuning, a test that does not fit the data, seeds or samples counted as independent that are not, a difference between conditions that the paper does not mention, a result left out, or a sentence stronger than its number. Recompute the two numbers the paper leans on most.`,
    visuals: `Your side is what the eye sees. Open every page in .research/preview/main-*.png and every figure of paper/figures/ as an image, one by one, and look at each at the size it is printed. Look for labels that are names from the code, such as tau_norm, a legend, label, or annotation that covers data or another text, text too small or cut off, colours that cannot be told apart in print or by a colour-blind reader, axes without a name or unit, a scale that exaggerates, bars without their uncertainty, a table wider than its column or with too many digits, a figure far from its text, large empty areas, and figures that look as if different people made them. Ask of each: does it show its finding at a glance, and is there a form that shows it better? Say so when a figure is missing that the argument needs.`,
    story: `Your side is the reader. Read the paper once from the title to the end, as a researcher from a neighbouring field who decides within five minutes whether to go on. Say where you would stop and why. Look for a question that is not clear or not interesting, an answer that comes late or changes between abstract, introduction, and conclusion, a report of what was done in place of an argument, terms and labels nobody explained, names of files, variables, or settings where words belong, paragraphs without a point, and repetition. Search for the closest published work yourself: does the paper name it, and is what it claims to add really new?`,
  },
  answer: `Two other critics judged the same paper on other sides. You do not know who they are, and being polite helps nobody. Test each of their problems against the source yourself. stands is true only when you found it to be real and worth repairing; otherwise it is false, and reason says what you found. Do not agree because it sounds right, and do not refuse because it is not yours. Then look at the paper again with what you have read: missed holds serious problems that none of you has named so far, and is empty when there are none.`,
};
