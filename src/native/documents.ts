import { invoke } from "@tauri-apps/api/core";
import type { Card, DocumentJSON } from "../canvas/geometry";

export type Name = { id: string; title: string };
export type Note = Name & { revision: number };
export type Destination =
  | { kind: "existing"; board: string }
  | { kind: "tree"; folders: Name[]; board: Name };
export type Payload =
  | { kind: "bookmark"; url: string }
  | { kind: "file"; asset: string }
  | { kind: "note"; text: string; document: DocumentJSON };
export const documents = (workspace: string) => {
  function send<T>(op: string, fields: object) {
    const request = JSON.stringify({ op, ...fields });
    if (new TextEncoder().encode(request).length > 256 * 1024)
      throw Error("This record exceeds the 256 KiB transfer limit.");
    return invoke<T>("documents", { workspace, request });
  }
  return {
    list: (scope: { board?: string; parent?: string }, after: string) =>
      send<Note[]>("list", { ...scope, after }),
    read: ({ id, revision }: Note) => send<Card>("read", { id, revision }),
    probe: (entries: { title: string; url?: string }[]) =>
      send<(string | null)[]>("probe", { entries }),
    add: (
      destination: Destination,
      entry: Name,
      index: number,
      content: Payload,
    ) =>
      send<{ id: string; board: string }>("add", {
        destination,
        entry,
        index,
        content,
      }),
  };
};
