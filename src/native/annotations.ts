import { invoke } from "@tauri-apps/api/core";
import type { Vector, Box } from "../drawing/vector";
import type { Asset } from "./files";

export type Mark = { rect: Box; text: string; vector: Vector; stamp: number };
export type Row = { id: string; mark: Mark };
export type Change = {
  page: number;
  id: string;
  before: Mark | null;
  after: Mark | null;
};
type Batch = { revision: number; rows: Row[]; more: boolean };
export function annotationData(
  workspace: string,
  { id: asset, hash, revision }: Asset,
) {
  const send = <T>(page: number, action: object) =>
    invoke<T>("annotations", {
      workspace,
      request: JSON.stringify({ asset, hash, revision, page, action }),
    });
  return {
    read: (page: number, after: string) =>
      send<Batch>(page, { op: "read", after }),
    write: ({ page, id }: Change, mark: Mark | null, expected: number) =>
      send<number>(page, { op: "write", id, expected, mark }),
  };
}
