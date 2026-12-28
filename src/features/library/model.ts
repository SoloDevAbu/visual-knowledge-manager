import { createContext, useContext, useEffect, useState } from "react";
import type { PointerEvent } from "react";
import {
  source,
  type NodeRef,
  type Browse,
  type Place,
  type Type,
  type Action,
} from "../../data/organization";
import { storageMessage } from "../../data/storage";
import { useTheme } from "../../state/theme";

export type Section = "home" | "favorites" | "recent" | "all" | "settings";
export type Route = Section | NodeRef;
export type Panel =
  | { mode: "new"; kind: Type; parent?: string | null }
  | { mode: "switch" }
  | {
      mode: "menu" | "rename" | "edit" | "move" | "add" | "delete";
      node: Place;
      x?: number;
      y?: number;
    };
export type Controller = {
  w: string;
  route: Route;
  current?: Place;
  panel?: Panel;
  go: (r: Route) => void;
  show: (p?: Panel) => void;
  change: (n: Place, a: Action) => Promise<void>;
  drag: (e: PointerEvent, n: Place) => void;
  drop: (e: PointerEvent, n?: Place) => void;
};
export const Library = createContext<Controller | null>(null);
export function useLibrary() {
  return useContext(Library)!;
}
export function refOf({ workspace, id, kind }: NodeRef) {
  return { workspace, id, kind };
}
export function message(error: unknown) {
  if (error === "referenced")
    return "Move or remove all contents first. Linked data cannot be deleted.";
  if (error === "conflict")
    return "The item changed or already belongs to this collection. Reload and try again.";
  if (error === "invalid")
    return "Check the name and destination. A folder cannot contain itself or exceed 64 levels.";
  return storageMessage(error);
}

// Keep even a fully expanded tree below the worker queue capacity.
const queue = new Set<() => void>();
let readers = 0;
function drain() {
  while (readers < 4 && queue.size) {
    const next = queue.values().next().value!;
    queue.delete(next);
    readers++;
    next();
  }
}
// Include the navigation key in rendered results as well as ignoring settled
// requests after cleanup. Never show the previous workspace for one frame.
export function useRead(query: Browse | NodeRef | null) {
  const native = useTheme((s) => s.status.startsWith("Local"));
  const scope = query && "scope" in query ? query.scope : null;
  const version = useTheme(({ generation: g }) =>
    !scope || scope === "workspaces"
      ? g.trail
      : scope === "collections"
        ? g.collections
        : scope === "branches"
          ? g.branches
          : g.boards,
  );
  const key = JSON.stringify(query);
  const [data, set] = useState<{
    key: string;
    rows?: Place[];
    error?: string;
  }>();
  const [retry, refresh] = useState(0);
  useEffect(() => {
    const parsed: Browse | NodeRef | null = JSON.parse(key);
    if (!parsed) return;
    let live = true;
    const api = source(native);
    function run() {
      if (!parsed) return;
      const request =
        "scope" in parsed ? api.browse(parsed) : api.trail(parsed);
      request
        .then((rows) => {
          if (live) set({ key, rows: native ? rows : structuredClone(rows) });
        })
        .catch((e) => {
          if (live) set({ key, error: storageMessage(e) });
        })
        .finally(() => {
          readers--;
          drain();
        });
    }
    queue.add(run);
    drain();
    return () => {
      queue.delete(run);
      live = false;
    };
  }, [key, native, version, retry]);
  return {
    ...(data?.key === key ? data : {}),
    retry: () => refresh((v) => v + 1),
  };
}

export function usePage(query: Omit<Browse, "after" | "limit">, size = 18) {
  const key = JSON.stringify(query);
  const [state, set] = useState<{ key: string; stack: string[] }>({
    key,
    stack: [],
  });
  const stack = state.key === key ? state.stack : [];
  const result = useRead({ ...query, limit: size + 1, after: stack.at(-1) });
  return {
    ...result,
    rows: result.rows?.slice(0, size),
    prev: stack.length ? () => set({ key, stack: stack.slice(0, -1) }) : null,
    next:
      (result.rows?.length ?? 0) > size
        ? () =>
            set({
              key,
              stack: [...stack.slice(-999), result.rows![size - 1]!.id],
            })
        : null,
  };
}
