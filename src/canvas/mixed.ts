import type { Shape } from "./geometry";
export const sources = new WeakMap<Shape, string>();
// A container command can create its own placement while updating existing
// members. Its inverse must delete the marker within that same transaction.
export function changes(from: Shape[], to: Shape[], replay: boolean) {
  const targets = new Map(to.map((p) => [p.id, p]));
  const rows = !to.length
    ? from
    : !from.length
      ? to
      : to.concat(from.filter((p) => !targets.has(p.id)));
  if (!replay)
    for (const p of from) {
      const next = targets.get(p.id);
      if (!next && p.org?.hidden)
        throw Error("Expand hidden content before deleting it.");
      if (p.org?.locked && (!next || next.org?.locked))
        throw Error("Unlock the selection first.");
      if (
        next &&
        !next.org?.kind &&
        p.org?.path?.length &&
        !next.org?.path?.length &&
        next.cluster !== p.org.inner &&
        next.cluster
      )
        throw Error("Use the frame controls to release members.");
      if (
        next &&
        (p.org?.kind || p.org?.path?.length) &&
        next.org === p.org &&
        next.cluster !== p.cluster
      )
        throw Error("Use Frames and layouts to manage containers.");
    }
  return { targets, rows };
}
import { capacity, order } from "./scene";
import { bounds, type Point } from "./geometry";
import { copyKeys } from "./ownership";
import { newId } from "../data/storage";
export function editable(p?: Shape) {
  const v = p?.vector;
  return (
    !!p?.card &&
    !p.org?.locked &&
    !(v && (v.points || v.kind === "arrow" || v.kind === "line"))
  );
}
export function copies(clip: Clip, z: number, point?: Point): Shape[] {
  const keys = copyKeys(clip.rows);
  const b = bounds(clip.rows);
  const d = 24 * (clip.count + 1);
  const dx = point ? point.x - (b.left + b.right) / 2 + 24 * clip.count : d;
  const dy = point ? point.y - (b.top + b.bottom) / 2 + 24 * clip.count : d;
  return clip.rows.map((p, i) => {
    const row = {
      ...p,
      ...keys(p),
      x: p.x + dx,
      y: p.y + dy,
      item: p.card && !p.card.bookmark ? newId() : p.item,
      revision: 0,
      card: p.card?.bookmark
        ? p.card
        : p.card
          ? { ...p.card, revision: 0 }
          : undefined,
      z: z + i,
    };
    if (row.org) row.org.locked = false;
    sources.set(row, p.id);
    return row;
  });
}

export type Clip = { workspace: string; rows: Shape[]; count: number };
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
  const ids = new Set(selected.map((p) => p.id));
  if (selected.some((p) => p.org?.path?.some((id) => !ids.has(id))))
    throw Error("Select the entire container to copy.");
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
