import type { Shape } from "./geometry";
import { newId } from "../data/storage";

// Remap placement keys and legacy cluster tokens independently from item identity.
export function copyKeys(rows: Shape[]) {
  const ids = new Map(rows.map((p) => [p.id, newId()]));
  function key(id: string) {
    if (!ids.has(id)) ids.set(id, newId());
    return ids.get(id)!;
  }
  return (p: Shape) => {
    const org = p.org && {
      ...p.org,
      inner: p.org.inner && key(p.org.inner),
      path: p.org.path?.map((id) => {
        if (!ids.has(id)) throw Error("Copy the whole container.");
        return key(id);
      }),
    };
    return { id: key(p.id), cluster: p.cluster ? key(p.cluster) : null, org };
  };
}

import { previewCards, sessionHooks } from "../data/preview";
export function duplicate(id: string, target: string) {
  if (previewCards.size >= 64) throw "busy";
  const copy = new Map<string, Shape>();
  const original = [...previewCards.get(id)!.values()],
    keys = copyKeys(original);
  for (const p of original) {
    const row = { ...p, ...keys(p), revision: 1 };
    copy.set(row.id, row);
  }
  sessionHooks.clone?.(
    target,
    new Map(original.map((p) => [p.id, copy.get(keys(p).id)!])),
  );
  previewCards.set(target, copy);
}
