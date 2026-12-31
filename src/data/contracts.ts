import type {
  Edit,
  DocumentJSON,
  Stack,
  Camera,
  Page as Viewport,
  Rect,
  Shape,
} from "../canvas/geometry";
export type Destination = { locate?: boolean; board: string; shape: Shape };
export type BoardRef = { workspace: string; board: string };
import type { Browse, Place, Mutation, NodeRef } from "./organization";
export type Appearance = {
  system: boolean;
  compact: boolean;
  large: boolean;
  reduced: boolean;
  grid: boolean;
  right: boolean;
  accent: number;
  paper: number;
  card: number;
  wire: number;
  route: number;
};
export type Layout = {
  appearance?: Appearance;
  width: number;
  collapsed: boolean;
  list: boolean;
  sort: "manual" | "name" | "modified" | "created";
};
export type Preferences = {
  layout: Layout;
  theme: "light" | "dark";
  workspace: string | null;
  board: string | null;
  revision: number;
};

export type Startup = { version: string; preferences: Preferences };

type Owned = { workspace: string };
export type Fields =
  | { kind: "workspace"; title: string }
  | (Owned &
      (
        | { kind: "board"; title: string }
        | { kind: "item"; title: string; format_version: 1; content: string }
        | {
            kind: "placement";
            board: string;
            item: string;
            x: number;
            y: number;
            width: number;
            height: number;
            z: number;
          }
        | { kind: "relationship"; source: string; target: string }
        | { kind: "asset"; digest: string; bytes: number; media_type: string }
        | { kind: "assetRef"; item: string; asset: string }
      ));
export type Kind = Fields["kind"];
type Projected =
  | Exclude<Fields, { kind: "item" }>
  | (Omit<Extract<Fields, { kind: "item" }>, "content"> & { content: null });
export type Entry<T = Fields> = {
  id: string;
  created_at: number;
  updated_at: number;
  revision: number;
  fields: T;
};
export type Summary = Entry<Projected>;
export type Page = { after: string | null; limit: number } & (
  | { collection: "workspaces"; owner: null }
  | {
      collection:
        | "boards"
        | "items"
        | "placements"
        | "itemPlacements"
        | "outgoing"
        | "incoming"
        | "assets"
        | "itemRefs"
        | "assetUsage";
      owner: string;
    }
);
export type Change = { id: string; expected: number } & (
  { op: "put"; fields: Fields } | { op: "delete"; kind: Kind }
);
export type StorageCode =
  | "invalid"
  | "missing"
  | "conflict"
  | "referenced"
  | "busy"
  | "permission"
  | "disk"
  | "damaged"
  | "newer"
  | "migration"
  | "backup"
  | "cancelled"
  | "worker"
  | "denied";
export type Operations = {
  references: [
    { target: BoardRef; query: string; item?: string },
    Destination[],
  ];
  note: [{ target: BoardRef; item: string; revision: number }, DocumentJSON];
  edit: [
    {
      target: BoardRef;
      gesture: { token: string; offset: number; total: number; edits: Edit[] };
    },
    null,
  ];
  stack: [{ target: BoardRef; query: Stack }, Shape[] | { part: Shape[] }];
  camera: [{ target: BoardRef }, Camera];
  saveCamera: [{ target: BoardRef; camera: Camera }, number];
  viewport: [
    { target: BoardRef; query: Viewport },
    Shape[] | { part: Shape[] },
  ];
  extent: [{ target: BoardRef }, Rect | null];
  browse: [{ query: Browse }, Place[]];
  trail: [NodeRef, Place[]];
  organize: [{ mutation: Mutation }, Preferences];
  preferences: [object, Preferences];
  save: [{ preferences: Preferences }, Preferences];
  reset: [{ expected: number }, Preferences];
  get: [{ kind: Kind; id: string }, Entry];
  page: [{ page: Page }, Summary[]];
  apply: [{ changes: Change[] }, null];
  diagnose: [object, StorageCode[]];
  cancel: [object, boolean];
};
