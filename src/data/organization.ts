import { request } from "../native/initialize";
import type { Layout } from "./contracts";
import { preview } from "./preview";

export type Type = "workspace" | "folder" | "project" | "board" | "collection";
export type NodeRef = { kind: Type; workspace: string; id: string };
export type Details = { title: string; icon: number; color: number };
export type Place = NodeRef &
  Details & {
    parent: string | null;
    favorite: boolean;
    opened: number | null;
    created: number;
    modified: number;
    position: number;
    revision: number;
  };
export type Browse = {
  scope:
    | "workspaces"
    | "branches"
    | "children"
    | "collections"
    | "members"
    | "all"
    | "favorites"
    | "recent";
  workspace?: string;
  parent?: string | null;
  filter?: string;
  sort?: Layout["sort"];
  after?: string;
  limit: number;
};
export type Action =
  | ({ type: "create"; parent: string | null } & Details)
  | ({ type: "edit" } & Details)
  | { type: "delete" }
  | { type: "duplicate"; copy: string; title: string }
  | { type: "move"; parent: string | null }
  | { type: "reorder"; up: boolean }
  | { type: "favorite"; value: boolean }
  | { type: "member"; collection: string; add: boolean };
export type Mutation = NodeRef & { action: Action; expected: number };
export const library = {
  browse: (query: Browse) => request("browse", { query }),
  trail: (target: NodeRef) => request("trail", target),
  mutate: async (mutation: Mutation) => request("organize", { mutation }),
};
export const source = (native: boolean) => (native ? library : preview);
