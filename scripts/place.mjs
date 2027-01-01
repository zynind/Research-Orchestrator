// Where the app, its data, and its address are. The launcher and the MCP server agree on them here.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export const root = join(import.meta.dirname, "..");
// A zip package carries the built app; in the repo the build is inside t3code.
export const packaged = existsSync(join(root, "app"));
export const server = join(root, packaged ? "app" : "t3code/apps/server", "dist/bin.mjs");
// A package's data holds credentials, so it stays outside a folder that may be shared again.
export const data =
  process.env.RESEARCH_DATA ?? (packaged ? join(homedir(), ".research-orchestrator") : join(root, ".t3-dev"));
export const port = process.env.RESEARCH_PORT ?? "5733";
const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
/** The environment in which the agents on this computer are found: their installers use folders that PATH may not include. */
export const withAgents = {
  ...process.env,
  [pathKey]: [process.env[pathKey], join(homedir(), ".local/bin"), ...(process.platform === "win32" ? [] : ["/opt/homebrew/bin", "/usr/local/bin"])]
    .filter(Boolean)
    .join(delimiter),
};
export const url = `http://127.0.0.1:${port}`;
