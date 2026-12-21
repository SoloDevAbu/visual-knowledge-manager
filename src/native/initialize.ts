import { invoke, isTauri } from "@tauri-apps/api/core";

export async function initialize() {
  if (!isTauri()) return "Browser preview";
  const version = await invoke<string>("initialize");
  return "Local · v" + version;
}
