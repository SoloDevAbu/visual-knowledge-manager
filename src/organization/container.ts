import { bounds, screen, type Shape, type Point } from "../canvas/geometry";
import type { View } from "../canvas/overlay";
import { newId } from "../data/storage";

export type Kind = "frame" | "section" | "group";
export type Org = {
  kind?: Kind;
  path?: string[];
  inner?: string;
  collapsed?: boolean;
  hidden?: boolean;
  locked?: boolean;
  rank?: number;
};

export function hit(p: Shape, world: Point) {
  const x = world.x - p.x,
    y = world.y - p.y;
  return (
    x >= 0 &&
    x <= p.width &&
    y >= 0 &&
    y <= p.height &&
    !!(
      p.org?.collapsed ||
      y <= 32 ||
      x <= 8 ||
      p.width - x <= 8 ||
      p.height - y <= 8
    )
  );
}

export function paint(
  ctx: CanvasRenderingContext2D,
  p: Shape,
  { c, size, dark }: View,
) {
  const kind = p.org?.kind;
  if (!kind || p.org?.hidden) return;
  const { x, y } = screen(c, size, p),
    w = p.width * c.zoom,
    h = p.height * c.zoom;
  if (w < 1 || h < 1) return;
  const ink =
    kind === "section"
      ? dark
        ? "#c4b6f5"
        : "#795ab1"
      : kind === "group"
        ? dark
          ? "#a7bed4"
          : "#577089"
        : dark
          ? "#74cfba"
          : "#227763";
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 1.5;
  if (kind === "group") ctx.setLineDash([6, 4]);
  if (p.org?.collapsed || kind === "section") {
    ctx.fillStyle = ink + (p.org?.collapsed ? "24" : "0a");
    ctx.fillRect(x, y, w, h);
  }
  ctx.strokeRect(x + 0.75, y + 0.75, w - 1.5, h - 1.5);
  if (w >= 36 && h >= 12) {
    const bar = Math.min(30, 32 * c.zoom, h);
    if (bar >= 8) {
      ctx.fillStyle = ink + "1f";
      ctx.fillRect(x, y, w, bar);
      ctx.fillStyle = ink;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.font = "600 " + Math.min(13, bar * 0.55) + "px system-ui";
      ctx.fillText(
        (p.org?.collapsed ? "▸ " : "") +
          (p.card?.title ?? kind) +
          (p.org?.locked ? " · Locked" : ""),
        x + 9,
        y + bar / 2,
        w - 18,
      );
    }
  }
  ctx.restore();
}

function check(rows: Shape[]) {
  const byId = new Map(rows.map((p) => [p.id, p]));
  for (const p of rows) {
    if (p.org?.locked) throw Error("Unlock the selection first.");
    const path = p.org?.path ?? [];
    if (path.length > 16 || new Set([...path, p.id]).size !== path.length + 1)
      throw Error("Invalid container path.");
    for (const id of path)
      if (!byId.get(id)?.org?.kind)
        throw Error("Select the whole container first.");
  }
}
function child(p: Shape, owner: string): Shape {
  const path = p.org?.path ?? [];
  if (path.length >= 16) throw Error("Containers can nest up to 16 levels.");
  const inner =
    p.org?.inner ??
    (!path.length && !p.org?.kind ? (p.cluster ?? undefined) : undefined);
  return {
    ...p,
    cluster: owner,
    org: { ...p.org, inner, path: [owner, ...path] },
  };
}
function box(rows: Shape[], center: Point) {
  if (!rows.length)
    return { x: center.x - 240, y: center.y - 160, width: 480, height: 320 };
  const b = bounds(rows);
  return {
    x: b.left - 28,
    y: b.top - 56,
    width: b.right - b.left + 56,
    height: b.bottom - b.top + 84,
  };
}
export function wrap(
  rows: Shape[],
  kind: Kind,
  title: string,
  center: Point,
  z: number,
  rank: number,
) {
  check(rows);
  if (rows.length >= 12000)
    throw Error("Leave space in the selection for the new container.");
  const id = newId();
  const marker: Shape = {
    id,
    item: newId(),
    revision: 0,
    z,
    style: 1,
    color: 0,
    cluster: id,
    org: { kind, rank },
    ...box(rows, center),
    card: {
      title: title.trim() || kind[0]!.toUpperCase() + kind.slice(1),
      text: "",
      revision: 0,
    },
  };
  return [...rows.map((p) => child(p, id)), marker];
}
export function addTo(rows: Shape[], owner: Shape) {
  check(rows);
  if (!owner.org?.kind || owner.org.path?.length || owner.org.collapsed)
    throw Error("Choose an expanded outer container.");
  const members = rows.filter((p) => p.cluster === owner.id);
  if (!members.length || members.length === rows.length)
    throw Error("Select the destination and the elements to add.");
  const result = rows.map((p) =>
    p.cluster === owner.id ? p : child(p, owner.id),
  );
  const b = bounds(rows.filter((p) => p.id !== owner.id));
  const x = Math.min(owner.x, b.left - 28),
    y = Math.min(owner.y, b.top - 56);
  return result.map((p) =>
    p.id === owner.id
      ? {
          ...owner,
          x,
          y,
          width: Math.max(owner.x + owner.width, b.right + 28) - x,
          height: Math.max(owner.y + owner.height, b.bottom + 28) - y,
        }
      : p,
  );
}

function visibility(rows: Shape[]) {
  const folded = new Set(rows.filter((p) => p.org?.collapsed).map((p) => p.id));
  return rows.map((p) => {
    const hidden = p.org?.path?.some((id) => folded.has(id)) ?? false;
    return hidden === !!p.org?.hidden ? p : { ...p, org: { ...p.org, hidden } };
  });
}
export function fold(rows: Shape[], owner: Shape) {
  check(rows);
  if (!owner.org?.kind) throw Error("Select a container.");
  return visibility(
    rows.map((p) =>
      p.id === owner.id
        ? { ...p, org: { ...p.org, collapsed: !p.org?.collapsed } }
        : p,
    ),
  );
}
export function dissolve(rows: Shape[], owner: Shape) {
  check(rows);
  if (!owner.org?.kind) throw Error("Select a container.");
  return visibility(
    rows
      .filter((p) => p.id !== owner.id)
      .map((p) => {
        if (!p.org?.path?.includes(owner.id)) return p;
        const path = p.org.path.filter((id) => id !== owner.id);
        const cluster = path[0] ?? (p.org.kind ? p.id : (p.org.inner ?? null));
        return {
          ...p,
          cluster,
          org: {
            ...p.org,
            path: path.length ? path : undefined,
            inner: path.length ? p.org.inner : undefined,
          },
        };
      }),
  );
}
