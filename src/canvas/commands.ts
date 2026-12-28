import { newId } from "../data/storage";
import type { boardData } from "../data/canvas";
import type { Shape, Point, Rect, Stack } from "./geometry";
import { order, capacity } from "./scene";
import { bounds, translate } from "./transforms";
export type Data = ReturnType<typeof boardData>;
export const tooMany =
  "Selection exceeds 12,000 placements. Select a smaller area.";
export async function collect(
  data: Data,
  alive: () => boolean,
  area?: Rect,
  cluster?: string,
) {
  const rows: Shape[] = [];
  let after: Stack["after"];
  while (alive()) {
    const page = await (area
      ? data.viewport({ bounds: area, limit: 100, after })
      : data.stack({ ascending: false, cluster, after }));
    rows.push(...page);
    if (rows.length > capacity) throw new Error(tooMany);
    if (page.length < 100) break;
    const last = page.at(-1)!;
    after = [last.z, last.id];
  }
  if (!alive()) return [];
  if (new Set(rows.map((p) => p.id)).size !== rows.length) throw "conflict";
  return rows;
}
export async function expand(data: Data, alive: () => boolean, rows: Shape[]) {
  const all = new Map(rows.map((p) => [p.id, p]));
  for (const cluster of new Set(rows.map((p) => p.cluster))) {
    if (!cluster || !alive()) continue;
    const group = await collect(data, alive, undefined, cluster);
    if (!alive()) return [];
    for (const p of group) {
      if (
        p.cluster !== cluster ||
        (all.has(p.id) && all.get(p.id)?.revision !== p.revision)
      )
        throw "conflict";
      all.set(p.id, p);
    }
    if (all.size > capacity) throw new Error(tooMany);
  }
  return [...all.values()];
}
const overflow =
  "Layer limit reached. Move fewer cards or reorder the edge layer first.";
export async function edge(data: Data, count: number, front = true) {
  const p = (await data.stack({ ascending: !front, limit: 1 }))[0];
  const start = front ? (p?.z ?? 0) + 1 : (p?.z ?? 0) - count;
  if (start + count - 1 > 2147483647 || start < -2147483648)
    throw new Error(overflow);
  return start;
}
export async function layer(
  data: Data,
  selected: Shape[],
  mode: string,
  alive: () => boolean,
) {
  const selection = selected.map((p) => p.id);
  const ids = new Set(selection);
  const ascending = mode === "forward";
  const extreme = mode === "front" || mode === "back";
  if (extreme) {
    const z = await edge(data, selected.length, mode === "front");
    return {
      before: selected,
      after: [...selected].sort(order).map((p, i) => ({ ...p, z: z + i })),
      selection,
    };
  }
  // Seek just beyond each selected run, including offscreen neighbours.
  const changed = new Map(selected.map((p) => [p.id, p]));
  const sorted = [...selected].sort(order);
  const before = selected.slice();
  if (!ascending) sorted.reverse();
  let run: Shape[] = [];
  let page: Shape[] = [];
  for (let i = 0; i < sorted.length && alive(); i++) {
    const p = sorted[i]!;
    run.push(p);
    const index = page.findIndex((q) => q.id === p.id);
    if (index < 0 || index + 1 === page.length)
      page = await data.stack({ ascending, after: [p.z, p.id] });
    else page = page.slice(index + 1);
    const next = page[0];
    if (next && ids.has(next.id)) continue;
    if (next) {
      if (
        next.z === p.z ||
        page[1]?.z === next.z ||
        run.some((q, j) => j && q.z === run[j - 1]!.z)
      )
        return normalize(data, selected, ascending, alive);
      before.push(next);
      changed.set(next.id, { ...next, z: run[0]!.z });
      for (let j = 0; j < run.length; j++)
        changed.set(run[j]!.id, { ...run[j]!, z: (run[j + 1] ?? next).z });
    }
    run = [];
  }
  if (before.length > capacity) throw new Error(tooMany);
  return { before, after: [...changed.values()], selection };
}
async function normalize(
  data: Data,
  selected: Shape[],
  ascending: boolean,
  alive: () => boolean,
) {
  const selection = selected.map((p) => p.id),
    ids = new Set(selection);
  const original = await collect(data, alive);
  if (alive()) {
    const byId = new Map(original.map((p) => [p.id, p]));
    if (selected.some((p) => byId.get(p.id)?.revision !== p.revision))
      throw "conflict";
  }
  const rows = [...original].sort(order);
  if (!ascending) rows.reverse();
  for (let i = rows.length - 2; i >= 0; i--)
    if (ids.has(rows[i]!.id) && !ids.has(rows[i + 1]!.id)) {
      [rows[i], rows[i + 1]] = [rows[i + 1]!, rows[i]!];
    }
  if (!ascending) rows.reverse();
  return {
    before: original,
    after: rows.map((p, i) => ({ ...p, z: i })),
    selection,
  };
}
type Clip = { workspace: string; rows: Shape[]; count: number };
let clipboard: Clip | undefined;
export function copy(workspace: string, selected: Shape[]) {
  const encoder = new TextEncoder();
  if (
    !selected.length ||
    selected.length > capacity ||
    selected.some(
      (p) =>
        ![p.x, p.y, p.width, p.height, p.z].every(Number.isFinite) ||
        p.width <= 0 ||
        p.height <= 0 ||
        !/^[a-f0-9]{32}$/.test(p.item) ||
        !Number.isInteger(p.z) ||
        p.z < -2147483648 ||
        p.z > 2147483647 ||
        (p.style !== 0 &&
          (!p.card ||
            ![1, 2].includes(p.style ?? 0) ||
            !p.card.title.trim() ||
            (p.card.rich && !p.card.document) ||
            encoder.encode(p.card.text).length > 1500)),
    )
  )
    throw new Error("Cannot copy an invalid or incomplete card.");
  // Bound temporary strings even for a rejected selection.
  let bytes = 2;
  for (let i = 0; i < selected.length; i += 50) {
    bytes +=
      encoder.encode(JSON.stringify(selected.slice(i, i + 50))).length -
      (i ? 1 : 2);
    if (bytes > 200 * 1024)
      throw new Error("Clipboard limit is 200 KiB. Select fewer cards.");
  }
  return { workspace, rows: [...selected].sort(order), count: 0 };
}
export function remember(clip: Clip) {
  clipboard = clip;
}
export function currentClip(workspace: string) {
  if (!clipboard || clipboard.workspace !== workspace)
    throw new Error("Copy cards within this workspace first.");
  return clipboard;
}
export function copies(clip: Clip, z: number, point?: Point): Shape[] {
  const groups = new Map<string, string>();
  const b = bounds(clip.rows);
  const d = 24 * (clip.count + 1);
  return translate(
    clip.rows,
    point ? point.x - (b.left + b.right) / 2 + 24 * clip.count : d,
    point ? point.y - (b.top + b.bottom) / 2 + 24 * clip.count : d,
  ).map((p, i) => {
    if (p.cluster && !groups.has(p.cluster)) groups.set(p.cluster, newId());
    return {
      ...p,
      id: newId(),
      item: p.card && !p.card.bookmark ? newId() : p.item,
      revision: 0,
      card: p.card?.bookmark
        ? p.card
        : p.card
          ? { ...p.card, revision: 0 }
          : undefined,
      z: z + i,
      cluster: p.cluster ? groups.get(p.cluster) : null,
    };
  });
}
