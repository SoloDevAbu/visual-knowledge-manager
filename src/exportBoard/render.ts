import { useTheme } from "../state/theme";
import { active } from "../assets/bridge";
import { type Rect, type Shape, bounds, origin } from "../canvas/geometry";
import { cards, textLayout } from "../canvas/overlay";
import { palette } from "../canvas/renderer";
import type { BoardRef } from "../data/contracts";
import { boardData } from "../data/canvas";
import { route, tip, tones } from "../graph/paths";
import { graph, type Wire } from "../native/graph";
import { overview } from "../native/advanced";
import { crop, type Sheet, type Options, type SceneInfo } from "./plan";

export type Tile = { x: number; y: number; width: number; height: number };
const grow = (r: Rect, n: number) => ({
  left: r.left - n,
  top: r.top - n,
  right: r.right + n,
  bottom: r.bottom + n,
});
function expand(r: Rect, x: number, y: number, w: number, h: number) {
  r.left = Math.min(r.left, x - w);
  r.right = Math.max(r.right, x + w);
  r.top = Math.min(r.top, y - h);
  r.bottom = Math.max(r.bottom, y + h);
}
function label(points: ReturnType<typeof route>) {
  const a = points[0]!,
    b = points.at(-1)!,
    c = points[1]!;
  return points.length === 3
    ? { x: (a.x + b.x + 2 * c.x) / 4, y: (a.y + b.y + 2 * c.y) / 4 }
    : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
export function source(target: BoardRef, selection: Shape[]) {
  const data = boardData(
      target,
      useTheme.getState().status.startsWith("Local"),
    ),
    read = graph(target.workspace);
  const ids = new Set(selection.map((s) => s.id));
  const layout = textLayout();
  let ink: typeof import("../drawing/vector") | undefined,
    container: typeof import("../organization/container") | undefined;
  let clock = performance.now();
  async function checkpoint(signal: AbortSignal) {
    if (performance.now() - clock >= 8) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      clock = performance.now();
    }
    signal.throwIfAborted();
  }
  async function* wires(bounds: Rect, selected: boolean, signal: AbortSignal) {
    let after = 0;
    for (;;) {
      await checkpoint(signal);
      const batch = await read("wires", {
        board: target.board,
        bounds: grow(bounds, 110),
        after,
      });
      if (batch.length)
        yield selected
          ? batch.filter((w) => ids.has(w.a.id) && ids.has(w.b.id))
          : batch;
      if (batch.length < 100) break;
      const cursor = batch.at(-1)!.seq;
      if (cursor <= after) throw Error("Connections changed. Reopen export.");
      after = cursor;
    }
  }
  async function inspect(signal: AbortSignal): Promise<SceneInfo> {
    const board = await data.extent();
    if (!board)
      throw Error(
        "There is nothing to export. Add something to this board first.",
      );
    const selected = selection.length ? bounds(selection) : undefined;
    let frames: Shape[] = [];
    try {
      frames = (await overview(target, true))
        .filter((p) => p.org?.kind === "frame" && !p.org.hidden)
        .sort(
          (a, b) =>
            (a.org!.rank ?? a.z) - (b.org!.rank ?? b.z) ||
            a.id.localeCompare(b.id),
        );
    } catch (e) {
      if (!(e instanceof Error && e.message.includes("100 containers")))
        throw e;
      // A large number of groups must not block frame exports. Use paged
      // placement projections and retain only the frame descriptors.
      let after: [number, string] | undefined;
      for (;;) {
        await checkpoint(signal);
        const page = await data.stack({ ascending: true, after, limit: 100 });
        for (const p of page)
          if (p.org?.kind === "frame" && !p.org.hidden) {
            if (frames.length === 500)
              throw Error(
                "Over 500 presentation frames. Split the board before exporting.",
                { cause: e },
              );
            frames.push(p);
          }
        if (page.length < 100) break;
        const end = page.at(-1)!;
        after = [end.z, end.id];
      }
      frames.sort(
        (a, b) =>
          (a.org!.rank ?? a.z) - (b.org!.rank ?? b.z) ||
          a.id.localeCompare(b.id),
      );
    }
    // The placements' union can exclude an outward bend or centered label.
    for await (const page of wires({ ...board }, false, signal))
      for (const w of page) {
        const pts = route(w.a, w.b, w.style.route),
          at = label(pts);
        for (const box of [
          board,
          selected && ids.has(w.a.id) && ids.has(w.b.id) ? selected : undefined,
        ]) {
          if (!box) continue;
          for (const p of pts) expand(box, p.x, p.y, 16, 16);
          if (w.style.label) expand(box, at.x, at.y, 104, 12);
        }
      }
    return { board, selected, frames };
  }
  // Native viewport pages are front-to-back. Keep just their seek keys
  // and replay them backwards to paint alpha in exact stacking order.
  async function* placements(bounds: Rect, signal: AbortSignal) {
    const cursors: ([number, string] | undefined)[] = [];
    let after: [number, string] | undefined;
    for (;;) {
      await checkpoint(signal);
      const page = await data.viewport({ bounds, after, limit: 100 });
      if (page.length < 100) {
        yield page.reverse();
        break;
      }
      if (cursors.length >= 10000)
        throw Error(
          "Over a million items in one tile. Crop to a smaller area.",
        );
      cursors.push(after);
      const p = page.at(-1)!;
      if (p.id === after?.[1]) throw Error("Board changed. Reopen export.");
      after = [p.z, p.id];
    }
    while (cursors.length) {
      await checkpoint(signal);
      const page = await data.viewport({
        bounds,
        after: cursors.pop(),
        limit: 100,
      });
      if (page.length !== 100) throw Error("Board changed. Reopen export.");
      yield page.reverse();
    }
  }
  async function render(
    canvas: HTMLCanvasElement,
    page: Sheet,
    o: Options,
    tile: Tile,
    signal: AbortSignal,
    pdfLayer = false,
  ) {
    const { width, height } = canvas;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw Error("Canvas memory unavailable. Reduce export scale.");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!pdfLayer && !(o.transparent && o.format === "png")) {
      ctx.fillStyle = o.background;
      ctx.fillRect(0, 0, width, height);
    }
    const area = crop(page, tile.x, tile.y, tile.width, tile.height);
    if (!area) return ctx;
    const x = page.x + tile.x / page.zoom,
      y = page.y + tile.y / page.zoom;
    const size = {
      width: tile.width / page.zoom,
      height: tile.height / page.zoom,
    };
    const view = {
      c: { ...origin, x: x + size.width / 2, y: y + size.height / 2 },
      size,
      dark: o.dark,
    };
    ctx.save();
    try {
      ctx.scale(width / size.width, height / size.height);
      // Clip to the requested area, never to the viewport of the live app.
      ctx.beginPath();
      ctx.rect(
        page.clip.left - x,
        page.clip.top - y,
        page.clip.right - page.clip.left,
        page.clip.bottom - page.clip.top,
      );
      ctx.clip();
      if (o.grid) {
        const step =
          24 * 2 ** -Math.min(0, Math.floor(Math.log2(width / size.width)));
        ctx.fillStyle = o.dark ? "#677976" : "#bdccc7";
        ctx.beginPath();
        for (let a = -x % step; a < size.width + step; a += step)
          for (let b = -y % step; b < size.height + step; b += step) {
            ctx.moveTo(a + step / 24, b);
            ctx.arc(a, b, step / 24, 0, Math.PI * 2);
          }
        ctx.fill();
      }
      for await (const wiresPage of wires(
        area,
        o.scope === "selection",
        signal,
      ))
        for (const wire of wiresPage)
          paintWire(ctx, wire, x, y, o.dark, pdfLayer);
      for await (const batch of placements(grow(area, 24), signal)) {
        for (const p of batch) {
          if (o.scope === "selection" && !ids.has(p.id)) continue;
          if (p.org?.hidden) continue;
          if (performance.now() - clock > 8) await checkpoint(signal);
          const left = p.x - x,
            top = p.y - y;
          if (p.vector) {
            ink ??= await import("../drawing/vector");
            ink.paint(ctx, p, view);
          } else if (p.org?.kind) {
            container ??= await import("../organization/container");
            container.paint(ctx, p, view);
          } else if (p.card?.file || p.card?.bookmark) {
            if (!active || active.data.target.board !== target.board)
              throw Error("Reopen this board to load its cached previews.");
            ctx.save();
            try {
              ctx.translate(left, top);
              ctx.fillStyle = palette(o.dark)[p.color ?? 0]!;
              ctx.strokeStyle = o.dark ? "#ffffff35" : "#21302d38";
              ctx.beginPath();
              ctx.roundRect(0, 0, p.width, p.height, 10);
              ctx.fill();
              ctx.stroke();
              ctx.beginPath();
              ctx.rect(14, 8, p.width - 28, p.height - 16);
              ctx.clip();
              if (p.card.file) {
                const f = await import("../assets/filePaint");
                await f.thumbnail(target.workspace, p.card.file)?.ready;
                f.draw(ctx, p, o.dark, p.card.file, active, true);
              } else if (p.card.bookmark) {
                const b = await import("../bookmarks/bookPaint");
                await Promise.all([
                  b.tile(target.workspace, p.item, p.card.bookmark.icon, true)
                    ?.ready,
                  b.tile(target.workspace, p.item, p.card.bookmark.image, false)
                    ?.ready,
                ]);
                b.draw(ctx, p, o.dark, active, true);
              }
            } finally {
              ctx.restore();
            }
          } else if (!p.style && !p.color) {
            ctx.fillStyle = o.dark ? "#63bfa3" : "#2b8773";
            ctx.fillRect(left, top, p.width, p.height);
            if (Math.min(p.width, p.height) >= 14) {
              ctx.fillStyle = o.dark ? "#26423d" : "#def2eb";
              ctx.fillRect(left + 3, top + 1, p.width - 4, p.height - 2);
            }
          } else cards(layout, ctx, [p], view, true);
        }
      }
    } finally {
      ctx.restore();
    }
    return ctx;
  }
  return { inspect, render, wires };
}
export type Source = ReturnType<typeof source>;
function paintWire(
  ctx: CanvasRenderingContext2D,
  w: Wire,
  x: number,
  y: number,
  dark: boolean,
  labelsOnly: boolean,
) {
  const points = route(w.a, w.b, w.style.route).map((p) => ({
      x: p.x - x,
      y: p.y - y,
    })),
    s = w.style;
  const start = points[0]!,
    end = points.at(-1)!;
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = tones[s.color]!;
  if (!labelsOnly) {
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    if (points.length === 3)
      ctx.quadraticCurveTo(points[1]!.x, points[1]!.y, end.x, end.y);
    else for (const p of points.slice(1)) ctx.lineTo(p.x, p.y);
    ctx.lineWidth = s.width;
    ctx.setLineDash(s.dash === 1 ? [8, 5] : s.dash === 2 ? [2, 4] : []);
    ctx.stroke();
    tip(ctx, points.at(-2)!, end, 8 + s.width);
    if (s.both) tip(ctx, points[1]!, start, 8 + s.width);
  }
  if (s.label) {
    const at = label(points);
    ctx.setLineDash([]);
    ctx.textAlign = "center";
    ctx.font = "600 12px system-ui";
    ctx.lineWidth = 5;
    ctx.strokeStyle = dark ? "#182322" : "#fff";
    ctx.strokeText(s.label, at.x, at.y + 4, 200);
    ctx.fillText(s.label, at.x, at.y + 4, 200);
  }
  ctx.restore();
}
