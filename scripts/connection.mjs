// Talks to the running app the way its own page does, for what its command line cannot do.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { data, server, url } from "./place.mjs";

const HOUR_MS = 3_600_000;
let session = null;

/** A token of this computer's own app. Making one starts the whole app, so it is kept for a while. */
function token() {
  if (session !== null && Date.now() - session.at < HOUR_MS / 2) return session.token;
  const made = spawnSync(
    process.execPath,
    [server, "auth", "session", "issue", "--base-dir", data, "--ttl", "1h", "--label", "Research Orchestrator MCP", "--token-only"],
    { encoding: "utf8", windowsHide: true },
  );
  if (made.status !== 0) throw new Error(`The app gave no access. ${(made.stderr || made.stdout).trim()}`);
  session = { token: made.stdout.trim(), at: Date.now() };
  return session.token;
}

/** The process of the app that runs on our data, or null. */
export async function running() {
  try {
    const { pid } = JSON.parse(readFileSync(join(data, "userdata/server-runtime.json"), "utf8"));
    process.kill(pid, 0);
    return (await fetch(url, { signal: AbortSignal.timeout(3_000) })).ok ? pid : null;
  } catch {
    return null;
  }
}

const reasonOf = ({ cause = [] }) =>
  cause.map(({ error, defect }) => error?.message ?? error?.detail ?? error?._tag ?? (typeof defect === "string" ? defect : defect?.message)).filter(Boolean).join(" ") || "The app refused.";

/** One request. Of a method that keeps sending, the first answer. */
export async function call(tag, payload = {}, seconds = 60) {
  if ((await running()) === null) throw new Error("The app is not open. Use open_app first.");
  const ticket = () =>
    fetch(`${url}/api/auth/websocket-ticket/rpc`, { method: "POST", headers: { authorization: `Bearer ${token()}` } });
  let asked = await ticket();
  if (asked.status === 401) {
    session = null;
    asked = await ticket();
  }
  if (asked.status === 503) throw new Error("The app is still preparing its data. Try again in a few seconds.");
  if (!asked.ok) throw new Error(`The app refused the connection (HTTP ${asked.status}).`);
  const { ticket: pass } = await asked.json();
  const socket = new WebSocket(`${url.replace("http", "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(pass)}`);
  try {
    return await new Promise((resolve, reject) => {
      const late = setTimeout(() => reject(new Error(`The app did not answer within ${seconds} seconds.`)), seconds * 1_000);
      const done = (settle) => (value) => (clearTimeout(late), settle(value));
      socket.onopen = () => socket.send(JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [] }));
      socket.onclose = () => done(reject)(new Error("The app closed the connection."));
      socket.onmessage = ({ data: text }) => {
        for (const message of [JSON.parse(text)].flat()) {
          if (message._tag === "Chunk") done(resolve)(message.values.at(-1));
          else if (message._tag === "Exit")
            if (message.exit._tag === "Success") done(resolve)(message.exit.value);
            else done(reject)(new Error(reasonOf(message.exit)));
          else if (message._tag === "Defect") done(reject)(new Error(String(message.defect?.message ?? message.defect)));
        }
      };
    });
  } finally {
    socket.onclose = null;
    socket.close();
  }
}

/** What the launcher knows of versions; null when the app was not started from a zip. */
export async function launcher(method = "GET", path = "/") {
  const place = await fetch(`${url}/research-update.json`, { cache: "no-store" }).catch(() => null);
  const found = place?.ok ? await place.json().catch(() => null) : null;
  if (!found?.url) return null;
  const answer = await fetch(found.url + path, { method, headers: { origin: url, authorization: `Bearer ${found.token}` } }).catch(() => null);
  return answer?.ok ? answer.json() : null;
}
