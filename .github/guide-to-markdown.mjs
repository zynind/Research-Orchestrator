// Writes docs/index.md from docs/index.html: node .github/guide-to-markdown.mjs <folder of the site>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const docs = join(process.argv[2], "docs");
const page = "https://zynind.github.io/Research-Orchestrator/docs/";
const main = /<main>([\s\S]*)<\/main>/.exec(readFileSync(join(docs, "index.html"), "utf8"))[1];

const inline = (html) =>
  html
    .replace(/<b>(.*?)<\/b>/g, "**$1**")
    .replace(/<code>(.*?)<\/code>/g, "`$1`")
    .replace(/<a href="([^"]+)">(.*?)<\/a>/g, (_, href, text) => `[${text}](${new URL(href, page)})`)
    .trim();
const items = (list, mark) =>
  [...list.matchAll(/<li>([\s\S]*?)<\/li>/g)].map(([, item], index) => `${mark(index)} ${inline(item)}`).join("\n");

const text = main
  .replace(/<ol>([\s\S]*?)<\/ol>/g, (_, list) => `\n${items(list, (index) => `${index + 1}.`)}\n`)
  .replace(/<ul>([\s\S]*?)<\/ul>/g, (_, list) => `\n${items(list, () => "-")}\n`)
  .replace(/<div><dt>([\s\S]*?)<\/dt><dd>([\s\S]*?)<\/dd><\/div>/g, (_, name, what) => `- ${inline(name)}: ${inline(what)}`)
  .replace(/<h([1-3])>(.*?)<\/h\1>/g, (_, level, title) => `\n${"#".repeat(Number(level))} ${title}\n`)
  .replace(/<p(?: class="lead")?>([\s\S]*?)<\/p>/g, (_, paragraph) => `\n${inline(paragraph)}\n`)
  .replace(/<img[^>]*>|<\/?(?:article|dl)[^>]*>/g, "")
  .replaceAll("&amp;", "&")
  .replace(/^[ \t]+/gm, "")
  .replace(/\n{3,}/g, "\n\n")
  .trim();

const left = /<\/?[a-z][^>]*>|&[a-z#0-9]+;/i.exec(text);
if (left) throw new Error(`docs/index.html has markup that this script does not turn into Markdown: ${left[0]}`);
writeFileSync(join(docs, "index.md"), `${text}\n`);
