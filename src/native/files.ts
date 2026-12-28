import { invoke, isTauri } from "@tauri-apps/api/core";
export type FileBadge = {
  id: string;
  bytes: number;
  media: string;
  linked: boolean;
  status: "available" | "missing" | "changed" | "denied";
  revision: number;
};
export type Asset = FileBadge & {
  name: string;
  created: number;
  placed: boolean;
  hash: string;
};
export type Batch = { ticket: string; count: number };
export type Cursor = [string, string];
export type Filter = {
  prefix: string;
  kind: string;
  sort: string;
  state: string;
  after?: Cursor;
};
export function files(workspace: string) {
  function send<T>(op: string, args: object = {}) {
    if (!isTauri())
      return Promise.reject(
        new Error("Import and manage local files in the desktop app."),
      );
    const request = JSON.stringify({ op, ...args });
    if (new TextEncoder().encode(request).length > 256 * 1024)
      return Promise.reject("invalid");
    return invoke<T>("files", { workspace, request });
  }
  return {
    list: (filter: Filter) =>
      send<{ rows: Asset[]; usage: number | null }>("list", { filter }),
    pick: () => send<Batch | null>("pick"),
    import: (ticket: string, linked: boolean) =>
      send<Asset>("import", { ticket, linked }),
    cancel: (ticket: string) => send<null>("cancel", { ticket }),
    action: (op: "check" | "relink" | "reveal" | "convert", id: string) =>
      send<Asset>(op, { id }),
    thumbnail: ({ id, revision }: FileBadge) =>
      invoke<ArrayBuffer>("thumbnail", { workspace, id, revision }),
  };
}
