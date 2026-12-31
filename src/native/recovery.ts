import { invoke } from "@tauri-apps/api/core";

export type Status = {
  folder: string | null;
  hours: number;
  keep: number;
  include: boolean;
  last: number;
  busy: boolean;
  pending: boolean;
  error: string | null;
  outcome: "idle" | "rejected" | "rolledBack" | "restored";
  progress: { phase: string; n: number; total: number } | null;
};
export type Snapshot = {
  id: string;
  time: number;
  automatic: boolean;
  managed: number;
  linked: number;
  included: boolean;
  missing: number;
  workspaces: number;
  boards: number;
  items: number;
  bytes: number;
  damaged?: boolean;
};
export type Page<T> = { rows: T[]; more: boolean };
export type Library = Page<Snapshot> & { used: number; count: number };
export type Review = Page<{ id: string; title: string }> & {
  summary: Snapshot;
};
export type Report = {
  files: number;
  missing: number;
  changed: number;
  orphan: number;
  search: boolean;
};
type Backup =
  | { op: "status" | "cancel" | "choose" | "create" | "discard" | "diagnose" }
  | { op: "configure"; hours: number; keep: number; include: boolean }
  | { op: "list"; offset: number; safety: boolean }
  | { op: "inspect"; id: string; offset: number; safety: boolean }
  | { op: "separate"; id: string; workspace: string; safety: boolean }
  | { op: "stage"; id: string; confirm: string; safety: boolean };
export function backup<T = void>(value: Backup) {
  return invoke<T>("backups", { request: JSON.stringify(value) });
}
export type Target = {
  kind: "item" | "board" | "page";
  target: string;
  title: string;
};
export type Version = {
  id: number;
  time: number;
  name: string;
  summary: string;
};
export type Removed = {
  id: string;
  kind: string;
  title: string;
  location: string;
  deleted: number;
  revision: number;
};
type History =
  | { op: "targets"; offset: number; filter: string }
  | { op: "list"; target: string; offset: number }
  | { op: "save"; target: string; name: string }
  | { op: "preview" | "restore" | "copy"; id: number };
type Trash =
  | { op: "list"; offset: number }
  | { op: "candidates"; kind: "item" | "asset"; offset: number }
  | {
      op: "delete";
      id: string;
      kind: "item" | "asset" | "workspace";
      revision: number;
    }
  | { op: "restore"; ids: string[] }
  | { op: "purge"; confirm: true; ids: string[] }
  | { op: "retention"; days: number };
export function versions<T = void>(workspace: string, value: History) {
  return invoke<T>("recovery_records", {
    versions: true,
    workspace,
    request: JSON.stringify(value),
  });
}
export function trash<T = void>(workspace: string, value: Trash) {
  return invoke<T>("recovery_records", {
    versions: false,
    workspace,
    request: JSON.stringify(value),
  });
}
