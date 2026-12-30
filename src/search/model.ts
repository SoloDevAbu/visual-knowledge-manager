export const kinds = [
  "workspace",
  "project",
  "folder",
  "collection",
  "board",
  "note",
  "bookmark",
  "file",
] as const;
export type Kind = (typeof kinds)[number];
export type Named = { id: string; name: string };
export type Rule = { field: string; name?: string; value: string };
export type Query = {
  text: string;
  board?: string | null;
  any: boolean;
  rules: Rule[];
};
export type Saved = Named & { smart: boolean; query: Query };
export type Tag = Named & { color?: string | null; uses: number };
export type Catalog = {
  tags: Tag[];
  saved: Saved[];
  workspaces: Named[];
  boards: Named[];
  recent: string[];
  pending: number;
};
export type Key = { scope: string; id: string };
export type Field = { kind: string; name: string; value: string };
export type Hit = Key & {
  workspace: string;
  library: string;
  title: string;
  snippet: string;
  kind: Kind;
  location: { board: string | null; placement: string | null; trail: string[] };
  tags: string[];
  fields: Field[];
};
export type Page = { hits: Hit[]; count: number };
export type Change =
  | ({ op: "tag"; color: string | null } & Named)
  | { op: "deleteTag" | "deleteSaved"; id: string }
  | { op: "assign"; items: Key[]; tag: string; remove: boolean }
  | { op: "field"; item: Key; kind: string; name: string; value: string | null }
  | ({ op: "save" } & Saved)
  | { op: "recent"; term: string | null };
export type SearchPort = {
  search(
    workspace: string | null,
    query: Query,
    offset: number,
    signal: AbortSignal,
  ): Promise<Page>;
  catalog(workspace: string, offset: number): Promise<Catalog>;
  change(workspace: string, change: Change): Promise<void>;
  subscribe(refresh: () => void): () => void;
  // Host must flush the active editor and resolve current placement before switching.
  navigate(hit: Hit): Promise<boolean>;
};
export const fresh = (): Query => ({ text: "", rules: [], any: false });
export const key = ({ scope, id }: Key) => ({ scope, id });
export const identity = ({ scope, id, workspace }: Hit) =>
  [workspace, scope, id].join("/");
export const newId = () => crypto.randomUUID().replaceAll("-", "");
