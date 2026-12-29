import { invoke } from "@tauri-apps/api/core";
import { newId, type SearchPort, type Hit, type Page } from "../search/model";
import type { Location } from "./graph";

function send<T>(op: string, args: object): Promise<T> {
  const request = JSON.stringify({ op, ...args });
  if (new TextEncoder().encode(request).length > 256 * 1024)
    return Promise.reject("invalid");
  return invoke<T>("universal_search", { request });
}
export function searchPort(navigate: SearchPort["navigate"]): SearchPort {
  return {
    navigate,
    catalog: (workspace, offset) => send("catalog", { workspace, offset }),
    change: (workspace, change) => send("change", { workspace, change }),
    subscribe(refresh) {
      window.addEventListener("search-changed", refresh);
      return () => window.removeEventListener("search-changed", refresh);
    },
    async search(workspace, query, offset, signal) {
      signal.throwIfAborted();
      const id = newId();
      const cancel = () => void send("cancel", { id }).catch(() => {});
      signal.addEventListener("abort", cancel, { once: true });
      try {
        return await send<Page>("search", { workspace, query, offset, id });
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
  };
}
export function maintenance(rebuild: boolean) {
  return send<void>("maintain", { rebuild });
}
export function resolve({ workspace, scope, id, location }: Hit) {
  return send<Location | null>("resolve", {
    workspace,
    scope,
    id,
    placement: location.placement,
  });
}
