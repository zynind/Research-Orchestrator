import assert from "node:assert/strict";
import { test } from "node:test";

import { covers, strayEdits } from "./upstream.ts";

const settings = { dropped: [".repos/", "AGENTS.md"], generated: ["i18n/"], edited: ["ws.ts"] };
const upstream = new Map([["ws.ts", "1"], ["app.ts", "1"], ["i18n/de.json", "1"], [".repos/a", "1"], ["AGENTS.md", "1"]]);

test("Research may add files, edit the listed ones, and leave out the dropped ones", () => {
  const ours = new Map([["ws.ts", "2"], ["app.ts", "1"], ["i18n/de.json", "2"], ["research/page.ts", "1"]]);
  assert.deepEqual(strayEdits(settings, upstream, ours), []);
});

test("an edited, deleted, or returned upstream file is reported", () => {
  assert.deepEqual(strayEdits(settings, upstream, new Map([["app.ts", "2"], ["AGENTS.md", "1"]])), ["app.ts", "AGENTS.md"]);
  assert.deepEqual(strayEdits(settings, upstream, new Map([["ws.ts", "1"]])), ["app.ts"]);
});

test("a folder covers only what is inside it", () => {
  assert.ok(covers(["i18n/"], "i18n/de.json"));
  assert.ok(!covers(["i18n/", "app"], "i18n2/de.json"));
  assert.ok(!covers(["app"], "app.ts"));
});
