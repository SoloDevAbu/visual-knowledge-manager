import { invoke } from "@tauri-apps/api/core";
import type { Catalog } from "../search/model";

export type Capture = {
  id: string;
  title: string;
  kind: "text" | "note" | "bookmark" | "file";
  snippet: string;
  created: number;
  placed: boolean;
  asset: string | null;
  tags: string[];
};
export type Captures = { count: number; rows: Capture[]; more: boolean };
export type Draft = { title: string; body: string; revision: number };
export type Mutation =
  | ({ op: "edit"; id: string } & Draft)
  | { op: "tag"; items: string[]; tag: string; remove: boolean }
  | { op: "file"; items: string[]; board: string }
  | { op: "archive"; items: string[]; restore: boolean };
type Request =
  | Mutation
  | { op: "count" }
  | { op: "detail"; id: string }
  | {
      op: "list";
      term: string;
      kind: string | null;
      state: string;
      offset: number;
      tag: string | null;
    };

export function inbox<T>(workspace: string, op: Request): Promise<T> {
  const request = JSON.stringify(op);
  if (new TextEncoder().encode(request).length > 256 * 1024)
    return Promise.reject("invalid");
  return invoke<T>("inbox", { workspace, request });
}
export function inboxCount(workspace: string) {
  return inbox<number>(workspace, { op: "count" });
}
export function choices(workspace: string, offset: number) {
  return invoke<Catalog>("universal_search", {
    request: JSON.stringify({ op: "catalog", workspace, offset }),
  });
}
