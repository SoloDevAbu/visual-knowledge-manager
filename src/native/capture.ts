import { invoke } from "@tauri-apps/api/core";

export type Selection = { name: string; token: string };
type Choice = { id: string; name: string };
export type Targets = {
  workspaces: Choice[];
  boards: Choice[];
  tags: Choice[];
  selected: string | null;
  last: { workspace: string; board: string | null } | null;
};
export type Draft = {
  id: string;
  workspace: string;
  board: string | null;
  tags: string[];
  kind: "text" | "note" | "bookmark" | "file";
  title: string;
  body: string;
};

export function openCapture() {
  return invoke<void>("capture_control", { open: true });
}
export async function setGlobalShortcut(combo: string) {
  await invoke<string>("capture_shortcut", { combo });
}
export function getGlobalShortcut() {
  return invoke<string>("capture_shortcut", { combo: null });
}
export function dismiss() {
  return invoke<void>("capture_control", { open: false });
}
export function pick() {
  return invoke<Selection | null>("capture_pick");
}
export function targets(workspace: string | null, offset: number) {
  return invoke<Targets>("capture_targets", { workspace, offset });
}
export function save(input: Draft, token?: string) {
  const request = JSON.stringify(input);
  if (new TextEncoder().encode(request).length > 262144)
    return Promise.reject("invalid");
  return invoke<void>("capture_save", { request, token: token ?? null });
}
