import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Operations, Startup } from "../data/contracts";

export async function initialize(): Promise<Startup | null> {
  if (!isTauri()) return null;
  const startup = await invoke<Startup>("initialize");
  void import("./indexing")
    .then(({ startIndexing }) => startIndexing())
    .catch(() => window.dispatchEvent(new Event("indexing-error")));
  return startup;
}

export async function request<K extends keyof Operations>(
  op: K,
  args: Operations[K][0],
): Promise<Operations[K][1]> {
  if (!isTauri()) throw new Error("Desktop required");
  const request = JSON.stringify({ ...args, op });
  if (new TextEncoder().encode(request).byteLength > 256 * 1024)
    throw new RangeError("Request too large");
  return invoke<Operations[K][1]>("storage", { request });
}

export function editing(active: boolean, quit = false) {
  return invoke<void>("editing", { active, quit });
}
