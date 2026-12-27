import { request } from "../native/initialize";
import type { BoardRef, Destination } from "./contracts";
import { previewCards, preview } from "./preview";
export async function references(
  target: BoardRef,
  native: boolean,
  query: string,
  item?: string,
): Promise<Destination[]> {
  if (native) return request("references", { target, query, item });
  const found = new Map<string, Destination>();
  for (const [board, rows] of previewCards) {
    if (!preview.owns(target.workspace, board)) continue;
    for (const shape of rows.values()) {
      if (
        shape.style !== 2 ||
        !shape.card ||
        (item
          ? item !== shape.item
          : !shape.card.title.toLowerCase().startsWith(query.toLowerCase()))
      )
        continue;
      if (!found.has(shape.item) || target.board === board)
        found.set(shape.item, { board, shape });
      if (found.size === 8) return [...found.values()];
    }
  }
  return [...found.values()];
}
