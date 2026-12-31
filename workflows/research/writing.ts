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
- Secondary comparisons, diagnostics, deviations from the plan, and failed runs go to the appendix. When one limits the answer, the limitations name it.
- Each figure and table shows one finding. Its caption says what to see and what the marks mean. Tables use booktabs, arrows for which way is better, and the same number of digits in a column.
- Write plain, specific prose in the active voice. Say what a number means, not only its value. No filler, no praise of the own work, and at most three em dashes.`;
