import {copyKeys} from "../canvas/ownership";
// An empty, volatile browser session. No browser storage or native content.
import type { Browse, Mutation, NodeRef, Place } from "./organization";
import type { DocumentJSON, Shape } from "../canvas/geometry";
export const documents = new Map<string, DocumentJSON>();
export const previewCards = new Map<string, Map<string, Shape>>();
export const previewPlace = (id: string) => nodes.get(id);
export const sessionHooks:{clone?:(board:string,pairs:Map<string,Shape>)=>void}={}
const nodes = new Map<string, Place>();
const members = new Map<string, Set<string>>();
let seq = 0;
function get(id: string) {
  const node = nodes.get(id);
  if (!node) throw "missing";
  return node;
}
function ancestors(parent?: string | null) {
  const path: Place[] = [];
  while (parent) {
    const p = get(parent);
    path.unshift(p);
    parent = p.parent;
  }
  return path;
}
export const preview = {
  owns: (workspace: string, id: string) =>
    nodes.get(id)?.workspace === workspace,
  async trail({ workspace, id }: NodeRef) {
    const node = get(id);
    return id === workspace
      ? [node]
      : [get(workspace), ...ancestors(node.parent), node];
  },
  async browse({
    scope,
    workspace,
    parent,
    sort,
    filter,
    after,
    limit,
  }: Browse) {
    const rows = Array.from(nodes.values()).filter((n) => {
      if (scope === "workspaces") return n.kind === "workspace";
      if (n.workspace !== workspace) return false;
      if (scope === "branches")
        return (
          ["project", "folder"].includes(n.kind) &&
          n.parent === (parent ?? null)
        );
      if (scope === "collections") return n.kind === "collection";
      if (
        n.kind !== "board" ||
        !n.title.toLowerCase().startsWith((filter ?? "").toLowerCase())
      )
        return false;
      switch (scope) {
        case "children":
          return n.parent === (parent ?? null);
        case "members":
          return members.get(parent!)?.has(n.id);
        case "favorites":
          return n.favorite;
        case "recent":
          return !!n.opened;
        default:
          return true;
      }
    });
    rows.sort(
      (a, b) =>
        (scope === "recent"
          ? b.opened! - a.opened!
          : scope === "workspaces" || sort === "name"
            ? a.title.localeCompare(b.title)
            : sort === "modified" || sort === "created"
              ? b[sort] - a[sort]
              : a.position - b.position) || a.id.localeCompare(b.id),
    );
    const start = after ? rows.findIndex((n) => n.id === after) + 1 : 0;
    return rows.slice(start, start + limit);
  },
  open(id: string) {
    nodes.set(id, { ...get(id), opened: Date.now() });
  },
  async mutate({ kind, workspace, id, expected, action: a }: Mutation) {
    const now = Date.now();
    if (a.type === "create") {
      if (
        nodes.size >= 15000 ||
        ancestors(a.parent).length >= (kind === "board" ? 65 : 64)
      )
        throw "invalid";
      nodes.set(id, {
        kind,
        workspace,
        id,
        icon: a.icon,
        color: a.color,
        title: a.title,
        revision: 1,
        created: now,
        modified: now,
        parent: a.parent,
        position: ++seq,
        opened: null,
        favorite: false,
      });
      return;
    }
    const old = get(id);
    if (old.revision !== expected || old.workspace !== workspace)
      throw "conflict";
    const n = { ...old, revision: expected + 1, modified: now };
    switch (a.type) {
      case "edit":
        n.title = a.title;
        n.color = a.color;
        n.icon = a.icon;
        break;
      case "favorite":
        n.favorite = a.value;
        break;
      case "duplicate":
        if (previewCards.has(id)) {
          if (previewCards.size >= 64) throw "busy";
          const copy = new Map<string, Shape>();
          const original=[...previewCards.get(id)!.values()],keys=copyKeys(original);
          for (const p of original) {
            const row={...p,...keys(p),revision:1}
            copy.set(row.id,row);
          }
          sessionHooks.clone?.(a.copy,new Map(original.map(p=>[p.id,copy.get(keys(p).id)!])));previewCards.set(a.copy, copy);
        }
        nodes.set(a.copy, {
          ...old,
          id: a.copy,
          title: a.title,
          revision: 1,
          position: ++seq,
          created: now,
          modified: now,
          favorite: false,
          opened: null,
        });
        return;
      case "member": {
        const set = members.get(a.collection) ?? new Set<string>();
        if (set.has(id) === a.add) throw "conflict";
        if (a.add) set.add(id);
        else set.delete(id);
        members.set(a.collection, set);
        break;
      }
      case "delete":
        for (const other of nodes.values())
          if (
            other.parent === id ||
            (kind === "workspace" && other.workspace === id && other.id !== id)
          )
            throw "referenced";
        members.delete(id);
        members.forEach((s) => s.delete(id));
        nodes.delete(id);
        previewCards.delete(id);
        return;
      case "move": {
        const path = ancestors(a.parent);
        if (
          path.some((p) => p.id === id || p.workspace !== workspace) ||
          path.length >= (kind === "board" ? 65 : 64)
        )
          throw "invalid";
        n.parent = a.parent;
        n.position = ++seq;
        break;
      }
      case "reorder": {
        const group = (p: Place) => (p.kind === "project" ? "folder" : p.kind);
        const neighbor = Array.from(nodes.values())
          .filter(
            (p) =>
              p.workspace === workspace &&
              group(p) === group(n) &&
              p.parent === n.parent &&
              (a.up ? p.position < n.position : p.position > n.position),
          )
          .sort(
            (x, y) =>
              Math.abs(x.position - n.position) -
              Math.abs(y.position - n.position),
          )[0];
        if (!neighbor) throw "missing";
        nodes.set(neighbor.id, {
          ...neighbor,
          position: n.position,
          revision: neighbor.revision + 1,
        });
        n.position = neighbor.position;
        break;
      }
    }
    nodes.set(id, n);
  },
};
