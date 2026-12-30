export type Point = { x: number; y: number };
export type Camera = Point & { zoom: number; grid: boolean; revision: number };
export type Size = { width: number; height: number };
export type DocumentJSON = { type: "doc"; content: unknown[] };
export type Card = {
  bookmark?: import("../native/bookmarks").Badge;
  file?: import("../native/files").FileBadge;
  rich?: boolean;
  document?: DocumentJSON;
  title: string;
  text: string;
  revision: number;
};
export type Shape = Point &
  Size & {
    org?: import("../organization/container").Org;
    vector?: import("../drawing/vector").Vector;
    id: string;
    item: string;
    z: number;
    revision?: number;
    style?: number;
    color?: number;
    cluster?: string | null;
    card?: Card;
  };
export type Edit = Shape & {
  copy_of?: string;
  whole_group?: string;
  stationary?: boolean;
  remove: boolean;
  restore?: number;
  item_revision?: number;
};
export type Stack = {
  ascending: boolean;
  limit?: number;
  after?: [number, string];
  cluster?: string;
};
export type Rect = { left: number; top: number; right: number; bottom: number };
export type Page = {
  bounds: Rect;
  exclude?: Rect;
  after?: [number, string];
  limit: number;
};
export const origin: Camera = { x: 0, y: 0, zoom: 1, grid: true, revision: 0 };
const clamp = (x: number, min: number, max: number) =>
  Math.min(max, Math.max(min, x));
const coord = (x: number) => clamp(x, -3e12, 3e12);
const scale = (zoom: number) => clamp(zoom, 1e-10, 64);
export function world(c: Camera, s: Size, p: Point) {
  return {
    x: c.x + (p.x - s.width / 2) / c.zoom,
    y: c.y + (p.y - s.height / 2) / c.zoom,
  };
}
export function screen(c: Camera, s: Size, p: Point) {
  return {
    x: (p.x - c.x) * c.zoom + s.width / 2,
    y: (p.y - c.y) * c.zoom + s.height / 2,
  };
}
export function pan(c: Camera, dx: number, dy: number): Camera {
  return { ...c, x: coord(c.x - dx / c.zoom), y: coord(c.y - dy / c.zoom) };
}
export function zoomAt(c: Camera, s: Size, factor: number, p: Point): Camera {
  const zoom = scale(c.zoom * factor);
  const delta = 1 / c.zoom - 1 / zoom;
  return {
    ...c,
    zoom,
    x: coord(c.x + (p.x - s.width / 2) * delta),
    y: coord(c.y + (p.y - s.height / 2) * delta),
  };
}
export function fit(c: Camera, s: Size, r: Rect | null): Camera {
  if (!r) return { ...c, x: 0, y: 0, zoom: 1 };
  return {
    ...c,
    x: coord((r.left + r.right) / 2),
    y: coord((r.top + r.bottom) / 2),
    zoom: scale(
      Math.min(
        Math.max(1, s.width - 80) / Math.max(0.01, r.right - r.left),
        Math.max(1, s.height - 80) / Math.max(0.01, r.bottom - r.top),
      ),
    ),
  };
}
export function viewport(c: Camera, s: Size, margin = 0): Rect {
  const w = (s.width / 2 + margin) / c.zoom,
    h = (s.height / 2 + margin) / c.zoom;
  return { left: c.x - w, right: c.x + w, top: c.y - h, bottom: c.y + h };
}
export function intersects(r: Rect, p: Shape) {
  return (
    p.x <= r.right &&
    p.x + p.width >= r.left &&
    p.y <= r.bottom &&
    p.y + p.height >= r.top
  );
}
export function contains(a: Rect, b: Rect) {
  return (
    a.left <= b.left &&
    a.top <= b.top &&
    a.right >= b.right &&
    a.bottom >= b.bottom
  );
}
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
