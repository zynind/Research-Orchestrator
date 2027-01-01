// Lets the agents on this computer control the app: research-app connect, or the button in the settings.
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

import { root, withAgents as env } from "./place.mjs";

const NAME = "research-orchestrator";
const windows = process.platform === "win32";
const AGENTS = {
  "Claude Code": { command: "claude", remove: ["mcp", "remove", "--scope", "user", NAME], add: ["mcp", "add", "--scope", "user", NAME, "--"] },
  Codex: { command: "codex", remove: ["mcp", "remove", NAME], add: ["mcp", "add", NAME, "--"] },
  Antigravity: { command: "agy", remove: ["mcp", "remove", NAME], add: ["mcp", "add", NAME] },
};

/** On Windows an agent may be a .cmd, which only a shell starts. */
const start = (command, args) =>
  windows
    ? spawnSync([command, ...args].map((part) => (/^[\w./:=-]+$/.test(part) ? part : `"${part}"`)).join(" "), { cwd: homedir(), env, shell: true, encoding: "utf8", windowsHide: true, timeout: 60_000 })
    : spawnSync(command, args, { cwd: homedir(), env, encoding: "utf8", timeout: 60_000 });

/** Adds the MCP server to each agent that is there. `problem` is why it could not. */
export function connect() {
  const node = join(root, "tools", windows ? "node.exe" : "node");
  return Object.entries(AGENTS).map(([name, { command, remove, add }]) => {
    if (spawnSync(windows ? "where" : "which", [command], { env, stdio: "ignore", windowsHide: true }).status !== 0) return { name, state: "missing" };
    // It may point to a folder the app was in before.
    start(command, remove);
    const { status, stdout, stderr } = start(command, [...add, node, join(root, "scripts/mcp.mjs")]);
    return status === 0 ? { name, state: "connected" } : { name, state: "failed", problem: (stderr || stdout || "It did not answer.").trim().split("\n").at(-1) };
  });
}
