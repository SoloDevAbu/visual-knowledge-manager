import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Shape, Rect } from "../canvas/geometry";
import type { Destination } from "../data/contracts";
export type Item = { id: string; title: string; kind: string };
export type Edge = {
  id: string;
  source: string;
  target: string;
  kind: "link" | "mention";
  both: number;
  visual: number;
  node: Item;
};
export type Style = {
  route: number;
  color: number;
  width: number;
  dash: number;
  both: boolean;
  label: string;
};
export type Wire = {
  id: string;
  revision: number;
  seq: number;
  a: Shape;
  b: Shape;
  style: Style;
};
export type Pair = { a: string; b: string; style: Style };
export type Location = Destination & { name: string };
export type Queries = {
  nodes: [{ after: string }, Item[]];
  locations: [{ item: string; after: string }, Location[]];
  neighbors: [
    { items: string[]; incoming: boolean; offset: number; kind?: string },
    { edges: Edge[]; count: number },
  ];
  wires: [{ board: string; bounds: Rect; after: number }, Wire[]];
  wire: [
    { board: string; id: string; revision: number; value: Pair | null },
    number,
  ];
  link: [{ id: string; source: string; target: string; remove: boolean }, null];
};
export function graph(w: string) {
  return async <K extends keyof Queries>(
    op: K,
    args: Queries[K][0],
  ): Promise<Queries[K][1]> => {
    if (!isTauri())
      return (await import("../graph/graphPreview")).simulate(
        w,
        op,
        args,
      ) as Queries[K][1];
    return invoke("graph", {
      workspace: w,
      request: JSON.stringify({ op, ...args }),
    });
  };
}
