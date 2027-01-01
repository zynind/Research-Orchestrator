// What an agent outside the app meets: node --test scripts/mcp.test.ts
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";

/** Speaks to the server as an agent does. No app runs on this data. */
async function talk(messages: ReadonlyArray<object | string>): Promise<ReadonlyArray<any>> {
  const child = spawn(process.execPath, [join(import.meta.dirname, "mcp.mjs")], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, RESEARCH_DATA: mkdtempSync(join(tmpdir(), "mcp-")), RESEARCH_PORT: "5796", RESEARCH_NO_WINDOW: "1" },
  });
  const answers: Array<any> = [];
  const lines = createInterface({ input: child.stdout }).on("line", (line) => answers.push(JSON.parse(line)));
  for (const message of messages) child.stdin.write(`${typeof message === "string" ? message : JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  child.stdin.end();
  await new Promise((done) => lines.on("close", done));
  return answers;
}
const use = (id: number, name: string, input: object = {}) => ({ id, method: "tools/call", params: { name, arguments: input } });

test("an agent can begin, and finds tools that explain themselves", async () => {
  const answers = await talk([
    { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/list" },
    { id: 3, method: "resources/list" },
    "not json",
  ]);
  const by = (id: number | null) => answers.find((answer) => answer.id === id);
  assert.equal(answers.length, 4, "a notification gets no answer");
  assert.equal(by(1).result.protocolVersion, "2025-06-18");
  assert.match(by(1).result.instructions, /app_status/);
  assert.equal(by(3).error.code, -32601);
  assert.equal(by(null).error.code, -32700);
  const { tools } = by(2).result;
  const names = tools.map(({ name }: any) => name);
  for (const mentioned of by(1).result.instructions.match(/\b[a-z]+_[a-z_]+\b/g)) assert.ok(names.includes(mentioned), `${mentioned} is a tool`);
  for (const { name, description, inputSchema } of tools) {
    assert.ok(description.length > 30, name);
    for (const key of inputSchema.required) assert.ok(key in inputSchema.properties, `${name} needs ${key}, which it does not describe`);
    for (const [key, field] of Object.entries<any>(inputSchema.properties)) assert.ok(field.type, `${name}.${key} has a type`);
  }
});

test("a closed app and a wrong input are explained, not hidden", async () => {
  const answers = await talk([
    use(1, "app_status"),
    use(2, "list_studies"),
    use(3, "answer_study", { run: "x" }),
    use(4, "connect_tool", { tool: "word", action: "check" }),
    use(5, "start_study", { folder: "somewhere" }),
    use(6, "list_studies", { all: true }),
    use(7, "nothing"),
  ]);
  const text = (id: number) => answers.find((answer) => answer.id === id).result;
  assert.match(text(1).content[0].text, /"open": false[\s\S]*open_app/);
  const wrong: ReadonlyArray<[number, RegExp]> = [[2, /open_app/], [3, /needs choice/], [4, /one of: undermind, colab/], [5, /whole path/], [6, /does not know all/], [7, /There are: app_status/]];
  for (const [id, reason] of wrong) {
    assert.equal(text(id).isError, true);
    assert.match(text(id).content[0].text, reason);
  }
});
