import type { Advanced } from "../canvas/advanced";
import type { Point, Shape } from "../canvas/geometry";
import type { Mode, LayoutRequest } from "./layout";
function run(data: LayoutRequest, signal: AbortSignal) {
  return new Promise<Point[]>((resolve, reject) => {
    if (signal.aborted) return reject("cancelled");
    const worker = new Worker(new URL("./arrangeWorker.ts", import.meta.url), {
      type: "module",
    });
    function done() {
      signal.removeEventListener("abort", abort);
      worker.terminate();
    }
    function abort() {
      done();
      reject("cancelled");
    }
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = () => {
      done();
      reject(Error("Layout failed. Try a smaller selection."));
    };
    worker.onmessage = (e) => {
      done();
      resolve(e.data);
    };
    try {
      worker.postMessage(data);
    } catch (e) {
      done();
      reject(e);
    }
  });
}

export async function arrange(
  port: Advanced,
  selection: Shape[],
  mode: Mode,
  spacing: number,
  anchor: string,
  signal: AbortSignal,
) {
  const locked = new Set(
    selection.filter((p) => p.org?.locked).map((p) => p.cluster ?? p.id),
  );
  const before = selection.filter((p) => !locked.has(p.cluster ?? p.id));
  if (new Set(before.map((p) => p.cluster ?? p.id)).size < 2)
    throw Error("Select at least two unlocked elements or groups.");
  if (!Number.isFinite(spacing) || spacing < 0 || spacing > 2048)
    throw Error("Use a spacing between 0 and 2,048.");
  const rows = before.map(({ id, item, x, y, width, height, cluster }) => ({
    id,
    item,
    x,
    y,
    width,
    height,
    cluster,
  }));
  const linked = ["tree", "hierarchy", "mind"].includes(mode);
  const ids = Array.from(new Set(rows.map((p) => p.item)));
  if (linked && ids.length > 500)
    throw Error("Select up to 500 items for a relationship layout.");
  const edges = linked ? await port.edges(ids) : [];
  const points = await run({ rows, mode, spacing, anchor, edges }, signal);
  if (points.length !== rows.length)
    throw Error("Layout could not be applied.");
  return { before, after: before.map((p, i) => ({ ...p, ...points[i]! })) };
}
