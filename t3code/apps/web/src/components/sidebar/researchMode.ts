import { useSyncExternalStore } from "react";

const KEY = "t3code:research-mode";

function remembered(): boolean {
  try {
    return sessionStorage.getItem(KEY) === "true";
  } catch {
    return false;
  }
}

let research = remembered();
const listeners = new Set<() => void>();

/** Whether the app is on Research rather than Code, also behind Settings and after a reload. */
export const inResearchMode = () => research;

export function setResearchMode(next: boolean): void {
  if (next === research) return;
  research = next;
  try {
    sessionStorage.setItem(KEY, String(next));
  } catch {
    // Without storage only a reload forgets it.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useResearchMode = () => useSyncExternalStore(subscribe, inResearchMode, () => false);
