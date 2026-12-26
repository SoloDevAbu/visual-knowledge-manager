import type { Shape, Point, Rect } from "./geometry";
export function bounds(rows: Shape[]): Rect {
  const r = {
    left: Infinity,
    top: Infinity,
    right: -Infinity,
    bottom: -Infinity,
  };
  for (const p of rows) {
    r.left = Math.min(r.left, p.x);
    r.right = Math.max(r.right, p.x + p.width);
    r.top = Math.min(r.top, p.y);
    r.bottom = Math.max(r.bottom, p.y + p.height);
  }
  return r;
}
export function handles({ left: l, right: r, top: t, bottom: b }: Rect) {
  const x = (l + r) / 2,
    y = (t + b) / 2;
  return {
    nw: [l, t],
    ne: [r, t],
    se: [r, b],
    sw: [l, b],
    n: [x, t],
    e: [r, y],
    s: [x, b],
    w: [l, y],
  };
}
export function translate(
  rows: Shape[],
  dx: number,
  dy: number,
  scratch?: Shape[],
) {
  if (scratch) {
    for (let i = 0; i < rows.length; i++) {
      const p = rows[i]!,
        out = scratch[i]!;
      out.x = p.x + dx;
      out.y = p.y + dy;
    }
    return scratch;
  }
  return rows.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
}
export function resize(
  rows: Shape[],
  r: Rect,
  handle: string,
  dx: number,
  dy: number,
  lock: boolean,
) {
  const w = r.right - r.left,
    h = r.bottom - r.top;
  const west = handle.includes("w"),
    north = handle.includes("n");
  const horizontal = west || handle.includes("e"),
    vertical = north || handle.includes("s");
  let sx = horizontal ? 1 + (west ? -dx : dx) / w : 1,
    sy = vertical ? 1 + (north ? -dy : dy) / h : 1;
  let mx = 0,
    my = 0;
  for (const p of rows) {
    mx = Math.max(mx, Math.min(1, 96 / p.width));
    my = Math.max(my, Math.min(1, 56 / p.height));
  }
  if (lock)
    sx = sy = Math.max(mx, my, Math.abs(sx - 1) > Math.abs(sy - 1) ? sx : sy);
  else {
    sx = Math.max(mx, sx);
    sy = Math.max(my, sy);
  }
  const x = horizontal ? (west ? r.right : r.left) : r.left + w / 2,
    y = vertical ? (north ? r.bottom : r.top) : r.top + h / 2;
  return rows.map((p) => ({
    ...p,
    x: x + (p.x - x) * sx,
    y: y + (p.y - y) * sy,
    width: Math.max(Math.min(96, p.width), p.width * sx),
    height: Math.max(Math.min(56, p.height), p.height * sy),
  }));
}
export type Guides = { x?: number; y?: number };
export function snap(
  r: Rect,
  delta: Point,
  handle: string,
  near: Shape[],
  zoom: number,
  grid: boolean,
) {
  const guides: Guides = {};
  function axis(axis: "x" | "y", a: number, b: number, lo: string, hi: string) {
    const d = delta[axis];
    const pts = handle
      ? handle.includes(lo)
        ? [a]
        : handle.includes(hi)
          ? [b]
          : []
      : [a, (a + b) / 2, b];
    if (!pts.length) return d;
    const step = 24 * 2 ** -Math.floor(Math.log2(zoom));
    let best = 6 / zoom,
      adjust = grid ? Math.round((pts[0]! + d) / step) * step - pts[0]! - d : 0;
    for (const p of near) {
      const start = p[axis],
        size = axis === "x" ? p.width : p.height;
      for (const target of [start, start + size / 2, start + size])
        for (const pt of pts) {
          const gap = target - (pt + d);
          if (Math.abs(gap) < best) {
            best = Math.abs(gap);
            adjust = gap;
            guides[axis] = target;
          }
        }
    }
    return d + adjust;
  }
  return {
    x: axis("x", r.left, r.right, "w", "e"),
    y: axis("y", r.top, r.bottom, "n", "s"),
    guides,
  };
}
export function arrange(rows: Shape[], mode: string) {
  const vertical = ["top", "bottom", "middle", "vertical"].includes(mode);
  const start = vertical ? "top" : "left",
    end = vertical ? "bottom" : "right";
  const units = new Map<string, Shape[]>();
  for (const p of rows) {
    const key = p.cluster ?? p.id;
    const group = units.get(key) ?? [];
    group.push(p);
    units.set(key, group);
  }
  const blocks = Array.from(units.values(), (members) => ({
    members,
    r: bounds(members),
  })).sort((a, b) => a.r[start] - b.r[start]);
  const outer = bounds(rows);
  const distribute = mode === "horizontal" || mode === "vertical";
  if (blocks.length < (distribute ? 3 : 2))
    throw new Error(
      distribute
        ? "Select three independent objects."
        : "Select two independent objects.",
    );
  const gap =
    (outer[end] -
      outer[start] -
      blocks.reduce((n, { r }) => n + r[end] - r[start], 0)) /
    (blocks.length - 1);
  let cursor = outer[start];
  return blocks.flatMap(({ r, members }) => {
    const d = distribute
      ? cursor - r[start]
      : mode === start
        ? outer[start] - r[start]
        : mode === end
          ? outer[end] - r[end]
          : (outer[start] + outer[end] - r[start] - r[end]) / 2;
    cursor += r[end] - r[start] + gap;
    return translate(members, vertical ? 0 : d, vertical ? d : 0);
  });
}
