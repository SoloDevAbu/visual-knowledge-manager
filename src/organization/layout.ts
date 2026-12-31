import type { Point, Shape } from "../canvas/geometry";

export type Mode =
  | "horizontal"
  | "vertical"
  | "grid"
  | "tree"
  | "hierarchy"
  | "mind"
  | "left"
  | "top"
  | "center"
  | "middle";
export type LayoutRequest = {
  rows: Pick<
    Shape,
    "id" | "item" | "width" | "height" | "x" | "y" | "cluster"
  >[];
  edges: { source: string; target: string }[];
  mode: Mode;
  spacing: number;
  anchor?: string;
};
type Block = Point & { width: number; height: number };
function group(rows: LayoutRequest["rows"]) {
  const ids = new Map<string, number>(),
    items = new Map<string, number>(),
    blocks: Block[] = [];
  const groups = rows.map(({ id, item, cluster, x, y, width, height }) => {
    const key = cluster ?? id;
    const index = ids.get(key) ?? blocks.length;
    ids.set(key, index);
    // Shared items can be placed more than once. Use the first selected
    // occurrence as the graph anchor and keep all occurrences in the layout.
    if (!items.has(item)) items.set(item, index);
    const b = blocks[index];
    if (!b) blocks.push({ x, y, width, height });
    else {
      b.width = Math.max(b.x + b.width, x + width) - Math.min(x, b.x);
      b.height = Math.max(b.y + b.height, y + height) - Math.min(y, b.y);
      b.x = Math.min(x, b.x);
      b.y = Math.min(y, b.y);
    }
    return index;
  });
  return { items, blocks, groups };
}

// Deterministic breadth-first spanning forest. Cycles, diamonds and repeated
// edges cannot place a block more than once.
function levels(
  blocks: Block[],
  items: Map<string, number>,
  edges: LayoutRequest["edges"],
) {
  const outgoing = blocks.map(() => new Set<number>()),
    children = new Set<number>();
  for (const { source, target } of edges) {
    const a = items.get(source),
      b = items.get(target);
    if (a === undefined || b === undefined || a === b) continue;
    outgoing[a]!.add(b);
    children.add(b);
  }
  if (!children.size)
    for (let i = 1; i < blocks.length; i++) outgoing[(i - 1) >> 1]!.add(i);
  const queue: number[] = [],
    seen = new Set<number>(),
    levels: number[][] = [];
  function add(i: number, level: number) {
    if (seen.has(i)) return;
    seen.add(i);
    queue.push(i);
    (levels[level] ??= []).push(i);
  }
  let read = 0;
  function visit(start: number) {
    add(start, 0);
    for (let depth = 1; read < queue.length; depth++) {
      const stop = queue.length;
      while (read < stop)
        for (const other of outgoing[queue[read++]!]!) add(other, depth);
    }
  }
  if (children.size)
    for (let i = 0; i < blocks.length; i++) if (!children.has(i)) visit(i);
  for (let i = 0; i < blocks.length; i++) if (!seen.has(i)) visit(i);
  return levels;
}

export function layout({
  rows,
  edges,
  mode,
  spacing,
  anchor,
}: LayoutRequest): Point[] {
  const { items, blocks, groups } = group(rows);
  if (
    blocks.length < 2 ||
    !Number.isFinite(spacing) ||
    spacing < 0 ||
    spacing > 2048
  )
    return [];
  const x = Math.min(...blocks.map((b) => b.x)),
    y = Math.min(...blocks.map((b) => b.y));
  const w = Math.max(...blocks.map((b) => b.width)) + spacing,
    h = Math.max(...blocks.map((b) => b.height)) + spacing;
  const targets: Point[] = [];
  if (mode === "tree" || mode === "hierarchy" || mode === "mind") {
    const bands = levels(blocks, items, edges);
    const span = Math.max(...bands.map((b) => b.length));
    bands.forEach((band, i) =>
      band.forEach((key, j) => {
        const b = blocks[key]!,
          offset = (span - band.length) / 2 + j;
        if (mode === "hierarchy")
          targets[key] = {
            x: x + i * w,
            y: y + offset * h + (h - spacing - b.height) / 2,
          };
        else if (mode === "tree")
          targets[key] = {
            x: x + offset * w + (w - spacing - b.width) / 2,
            y: y + i * h,
          };
        else {
          const slot = i ? Math.floor(j / 2) : j;
          const size = i ? Math.ceil((band.length - (j % 2)) / 2) : band.length;
          const side = j % 2 ? -1 : 1;
          targets[key] = {
            x: x + (bands.length - 1 + side * i) * w,
            y:
              y + ((span - size) / 2 + slot) * h + (h - spacing - b.height) / 2,
          };
        }
      }),
    );
  } else {
    let cursor = 0;
    const side = Math.ceil(Math.sqrt(blocks.length)),
      a = blocks[groups[rows.findIndex((p) => p.id === anchor)] ?? 0]!;
    blocks.forEach((b, i) => {
      switch (mode) {
        case "horizontal":
          targets.push({ x: x + cursor, y });
          cursor += b.width + spacing;
          break;
        case "vertical":
          targets.push({ x, y: y + cursor });
          cursor += b.height + spacing;
          break;
        case "grid":
          targets.push({
            x: x + (i % side) * w,
            y: y + Math.floor(i / side) * h,
          });
          break;
        case "left":
          targets.push({ x: a.x, y: b.y });
          break;
        case "top":
          targets.push({ x: b.x, y: a.y });
          break;
        case "center":
          targets.push({ x: a.x + (a.width - b.width) / 2, y: b.y });
          break;
        case "middle":
          targets.push({ x: b.x, y: a.y + (a.height - b.height) / 2 });
          break;
      }
    });
  }
  return rows.map((p, i) => {
    const j = groups[i]!,
      t = targets[j]!,
      b = blocks[j]!;
    return { x: p.x + (t.x - b.x), y: p.y + (t.y - b.y) };
  });
}
