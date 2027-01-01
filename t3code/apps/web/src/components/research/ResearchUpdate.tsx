import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ArrowUpCircleIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { SettingsRow } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import { isNewerRelease } from "./research.logic";

/** The launcher is on this computer, and asks GitHub at most every two minutes. */
const CHECK_MS = 20_000;

/** Where scripts/update.mjs answers. The app run from the repo has no such file. */
const Launcher = Schema.Struct({ url: Schema.String, token: Schema.String });
const Update = Schema.Struct({
  version: Schema.String,
  latest: Schema.NullOr(Schema.String),
  /** The zip of the latest version, for a person who has to install it by hand. */
  url: Schema.NullOr(Schema.String),
  step: Schema.Literals(["idle", "downloading", "ready", "restarting", "failed"]),
  percent: Schema.optional(Schema.Number),
});
type Update = typeof Update.Type;
const Connected = Schema.Struct({
  agents: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      state: Schema.Literals(["connected", "missing", "failed"]),
      problem: Schema.optional(Schema.String),
    }),
  ),
});
const decodeConnected = Schema.decodeUnknownSync(Connected);
const decodeLauncher = Schema.decodeUnknownSync(Launcher);
const decodeUpdate = Schema.decodeUnknownSync(Update);

async function ask<A>(
  method: "GET" | "POST",
  path: string,
  decode: (answer: unknown) => A,
): Promise<A | null> {
  try {
    const place = await fetch("/research-update.json", { cache: "no-store" });
    const { url, token } = decodeLauncher(await place.json());
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
    });
    return response.ok ? decode(await response.json()) : null;
  } catch {
    // Not from a zip, or the app is being swapped.
    return null;
  }
}

function useUpdate() {
  const [update, setUpdate] = useState<Update | null>(null);
  const busy = update?.step === "downloading" || update?.step === "restarting";
  const restartingTo = update?.step === "restarting" ? update.latest : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the launcher, which cannot push, how far the update is
  useEffect(() => {
    let left = false;
    const check = async () => {
      const next = await ask("GET", "/", decodeUpdate);
      if (left || next === null) return;
      // The app that answers now is the one that was opened again, so this page is of the old one.
      if (restartingTo !== null && next.step !== "restarting") window.location.reload();
      else setUpdate(next);
    };
    if (!busy) void check();
    const timer = setInterval(() => void check(), busy ? 1_000 : CHECK_MS);
    // A person who comes back to the app hears of a new version at once.
    const back = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      left = true;
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
      clearInterval(timer);
    };
  }, [busy, restartingTo]);
  const send = async (path: "/download" | "/restart") => {
    const next = await ask("POST", path, decodeUpdate);
    if (next !== null) setUpdate(next);
  };
  return { update, send };
}

/** The installed version, and whether it is the newest. The app run from the repo has none. */
export function VersionRow() {
  const gt = useGT();
  const { update } = useUpdate();
  if (update === null) return null;
  const { version, latest } = update;
  return (
    <SettingsRow
      title={gt`Version`}
      control={
        <span className="text-sm tabular-nums">
          {version}
          {latest === null ? null : (
            <span className="ms-2 text-muted-foreground">
              {isNewerRelease(latest, version)
                ? gt`Version ${{ version: latest }} is available`
                : gt`Up to date`}
            </span>
          )}
        </span>
      }
    />
  );
}

/** Lets the agents on this computer control the app over MCP. Only the launcher can add it to them. */
export function ConnectAgentsRow() {
  const gt = useGT();
  const { update } = useUpdate();
  const [busy, setBusy] = useState(false);
  if (update === null) return null;
  const connect = async () => {
    setBusy(true);
    const agents = (await ask("POST", "/connect", decodeConnected))?.agents ?? [];
    setBusy(false);
    const named = (state: string) =>
      agents
        .filter((agent) => agent.state === state)
        .map(({ name }) => name)
        .join(", ");
    const connected = named("connected");
    toastManager.add(
      connected === ""
        ? {
            type: "error",
            title: gt`No agent could be connected`,
            description: agents.flatMap(({ problem }) => problem ?? []).join("\n") || undefined,
          }
        : {
            type: "success",
            title: gt`Connected: ${{ agents: connected }}`,
            description: gt`Start them again, then tell them what to research.`,
          },
    );
  };
  return (
    <SettingsRow
      title={gt`Control from your agents`}
      description={gt`Claude Code, Codex, and Antigravity can run this app for you.`}
      control={
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void connect()}>
          {busy ? <T>Connecting…</T> : <T>Connect</T>}
        </Button>
      }
    />
  );
}

/** Tells the person once about each new version, and installs it from a button in the sidebar. */
export function ResearchUpdate() {
  const { update, send } = useUpdate();
  return update === null || update.latest === null ? null : isNewerRelease(
      update.latest,
      update.version,
    ) ? (
    <UpdateButton update={update} send={send} />
  ) : null;
}

function UpdateButton({
  update,
  send,
}: {
  readonly update: Update;
  readonly send: (path: "/download" | "/restart") => Promise<void>;
}) {
  const gt = useGT();
  const [told, setTold] = useLocalStorage("research:update-told", "", Schema.String);
  const [open, setOpen] = useState(false);
  const version = update.latest ?? "";
  const percent = update.percent ?? 0;
  const title = gt`Version ${{ version }} is available`;
  const stays = gt`Your research and settings stay. Research under way goes on after the restart.`;
  const label = {
    idle: gt`Update available`,
    failed: gt`Update available`,
    downloading: gt`Downloading ${{ percent }}%`,
    ready: gt`Restart to update`,
    restarting: gt`Restarting…`,
  }[update.step];
  const show = gt`Update`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows a notification when the check finds a version
  useEffect(() => {
    if (told === version) return;
    setTold(version);
    const toast: ReturnType<typeof toastManager.add> = toastManager.add({
      type: "info",
      title,
      timeout: 0,
      data: { hideCopyButton: true },
      actionProps: {
        children: show,
        onClick: () => {
          toastManager.close(toast);
          setOpen(true);
        },
      },
    });
  }, [told, version, setTold, title, show]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button size="sm" variant="outline" className="w-full" />}>
        <ArrowUpCircleIcon />
        <span className="tabular-nums">{label}</span>
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" className="w-(--anchor-width)">
        <div className="space-y-3">
          <PopoverTitle>{gt`Version ${{ version }}`}</PopoverTitle>
          {update.step === "failed" ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              <T>The update did not work. Try again, or install the zip yourself.</T>
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">{stays}</p>
          )}
          {/* The button in the sidebar shows how far the download is. */}
          {update.step === "downloading" ? null : (
            <div className="flex flex-col gap-2">
              {update.step === "ready" || update.step === "restarting" ? (
                <Button
                  size="sm"
                  disabled={update.step === "restarting"}
                  onClick={() => void send("/restart")}
                >
                  {label}
                </Button>
              ) : (
                <Button size="sm" onClick={() => void send("/download")}>
                  {show}
                </Button>
              )}
              {update.step === "failed" && update.url !== null ? (
                <Button size="sm" variant="outline" render={<a href={update.url} />}>
                  <T>Download zip</T>
                </Button>
              ) : null}
            </div>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
