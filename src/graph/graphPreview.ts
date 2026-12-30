import { newId } from "../data/storage";
// Browser preview is volatile. Never persist or contact the network.
import {
  sessionHooks,
  documents,
  previewCards,
  previewPlace,
} from "../data/preview";
import type { Queries, Edge, Item, Wire } from "../native/graph";
const wires = new Map<string, Wire & { board: string }>(),
  links = new Map<string, Queries["link"][0]>();
let seq = 0;
sessionHooks.clone = (board, pairs) => {
  const batch = [];
  for (const v of wires.values()) {
    const a = pairs.get(v.a.id),
      b = pairs.get(v.b.id);
    if (a && b)
      batch.push({ ...v, id: newId(), board, a, b, seq: ++seq, revision: 1 });
  }
  if (wires.size + batch.length > 3000) throw "busy";
  for (const v of batch) wires.set(v.id, v);
};

// Session documents are immutable. Cache only their target IDs.
const references = new WeakMap<object, Set<string>>();
function targets(doc: object) {
  const known = references.get(doc);
  if (known) return known;
  const ids = new Set<string>();
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    const node = value as {
      type?: string;
      attrs?: { item?: string };
      content?: unknown[];
    };
    if (node.type === "reference" && node.attrs?.item) ids.add(node.attrs.item);
    node.content?.forEach(visit);
  }
  visit(doc);
  references.set(doc, ids);
  return ids;
}
export function simulate(
  w: string,
  op: keyof Queries,
  args: Queries[keyof Queries][0],
) {
  const places = [...previewCards].filter(
    ([b]) => previewPlace(b)?.workspace === w,
  );
  const nodes = new Map<string, Item>(),
    edges = new Map<string, Edge>();
  const location = [];
  for (const [board, rows] of places)
    for (const p of rows.values()) {
      nodes.set(p.item, {
        id: p.item,
        title: p.card?.title ?? "Card",
        kind: p.card?.bookmark
          ? "bookmark"
          : p.card?.file
            ? "file"
            : p.style === 2
              ? "note"
              : "text",
      });
      if ("item" in args && p.item === args.item && p.id > args.after)
        location.push({ shape: p, board, name: previewPlace(board)?.title });
    }
  if (op === "locations")
    return location
      .sort((a, b) => a.shape.id.localeCompare(b.shape.id))
      .slice(0, 25);
  if (op === "nodes" && "after" in args)
    return [...nodes.values()]
      .filter((n) => n.id > String(args.after))
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, 100);
  if ("board" in args) {
    const rows = previewCards.get(args.board);
    if ("revision" in args) {
      if ((wires.get(args.id)?.revision ?? 0) !== args.revision)
        throw "conflict";
      if (!args.value) {
        wires.delete(args.id);
        return 0;
      }
      const a = rows?.get(args.value.a),
        b = rows?.get(args.value.b);
      if (!a || !b || a.item === b.item || wires.size >= 3000) throw "invalid";
      if (
        [...wires.values()].some(
          (v) => v.id !== args.id && v.a.id === a.id && v.b.id === b.id,
        )
      )
        throw "conflict";
      wires.set(args.id, {
        board: args.board,
        id: args.id,
        a,
        b,
        style: args.value.style,
        seq: ++seq,
        revision: seq,
      });
      return seq;
    }
    return [...wires.values()]
      .filter(
        (v) =>
          v.board === args.board &&
          v.seq > args.after &&
          rows?.has(v.a.id) &&
          rows.has(v.b.id) &&
          !rows.get(v.a.id)?.org?.hidden &&
          !rows.get(v.b.id)?.org?.hidden,
      )
      .sort((a, b) => a.seq - b.seq)
      .slice(0, 100)
      .map((v) => ({ ...v, a: rows?.get(v.a.id), b: rows?.get(v.b.id) }));
  }
  if ("remove" in args) {
    if (args.remove) links.delete(args.id);
    else if (links.size < 3000) links.set(args.id, args);
    else throw "busy";
    return null;
  }
  if ("incoming" in args) {
    function add(
      id: string,
      source: string,
      target: string,
      both: number,
      visual: number,
    ) {
      if (!("incoming" in args) || !nodes.has(source) || !nodes.has(target))
        return;
      const node = nodes.get(args.incoming ? source : target)!;
      if (args.items.includes(args.incoming ? target : source))
        edges.set(source + target, {
          id,
          source,
          target,
          both,
          visual,
          kind: "link",
          node,
        });
    }
    for (const [source, doc] of documents) {
      if (!nodes.has(source)) continue;
      for (const target of targets(doc)) {
        const id = source + target;
        if (args.items.includes(args.incoming ? target : source))
          edges.set("m" + id, {
            id,
            source,
            target,
            both: 0,
            visual: 0,
            kind: "mention",
            node: nodes.get(args.incoming ? source : target) ?? {
              id: target,
              title: "Unavailable item",
              kind: "missing",
            },
          });
      }
    }
    for (const l of links.values()) add(l.id, l.source, l.target, 0, 0);
    for (const v of wires.values()) {
      add(v.id, v.a.item, v.b.item, +v.style.both, 1);
      if (v.style.both) add(v.id, v.b.item, v.a.item, 1, 1);
    }
    const result = [...edges.values()].filter(
      (e) => !args.kind || e.kind === args.kind,
    );
    return {
      edges: result.slice(args.offset, args.offset + 100),
      count: result.length,
    };
  }
  throw "invalid";
}
