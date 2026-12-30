import { painter } from "./advanced";
import { drawLink } from "../bookmarks/bridge";
import { active, fileLabel } from "../assets/bridge";
import {
  screen,
  type Shape,
  type Camera,
  type Size,
  type Rect,
} from "./geometry";
import { backingSize, palette } from "./renderer";
import { bounds, handles, type Guides } from "./transforms";

export const colors = ["Paper", "Mint", "Sky", "Lavender", "Honey", "Rose"];
export function layer(surface: HTMLElement, front = false) {
  const canvas = document.createElement("canvas");
  canvas.className = "ink";
  canvas.ariaHidden = "true";
  let active = false;
  let previous: Rect | undefined;
  if (front) canvas.dataset.feedback = "";
  return {
    begin(size: Size, needed: boolean, dirty?: Rect) {
      if (!needed) {
        if (active) {
          canvas.remove();
          canvas.width = 1;
          active = false;
        }
        return;
      }
      if (!active) {
        surface.insertBefore(canvas, surface.querySelector("[data-feedback]"));
        active = true;
      }
      const px = backingSize(size, devicePixelRatio);
      if (canvas.width !== px.width) canvas.width = px.width;
      if (canvas.height !== px.height) canvas.height = px.height;
      const ctx = canvas.getContext("2d")!;
      ctx.setTransform(
        px.width / size.width,
        0,
        0,
        px.height / size.height,
        0,
        0,
      );
      // Include handles, outlines and antialiasing. Guides and label
      // passes cover the whole surface. Resizing clears the bitmap.
      if (previous) {
        const x = Math.max(0, previous.left - 8),
          y = Math.max(0, previous.top - 8);
        const w = Math.min(size.width, previous.right + 8) - x,
          h = Math.min(size.height, previous.bottom + 8) - y;
        if (w > 0 && h > 0) ctx.clearRect(x, y, w, h);
      } else ctx.clearRect(0, 0, size.width, size.height);
      previous = dirty;
      return ctx;
    },
    dispose() {
      canvas.remove();
      canvas.width = 1;
    },
  };
}
export type View = { c: Camera; size: Size; dark: boolean };
export function rect(r: Rect, { c, size }: View) {
  const a = screen(c, size, { x: r.left, y: r.top }),
    b = screen(c, size, { x: r.right, y: r.bottom });
  return { left: a.x, top: a.y, right: b.x, bottom: b.y };
}
export function textLayout() {
  const cache = new Map<
    string,
    {
      width: number;
      height: number;
      note: boolean;
      text: string;
      lines: string[];
    }
  >();
  return (ctx: CanvasRenderingContext2D, p: Shape, note: boolean) => {
    const { width, height } = p,
      text = p.card!.text,
      old = cache.get(p.id);
    if (
      old &&
      old.width === width &&
      old.height === height &&
      old.note === note &&
      old.text === text
    )
      return old.lines;
    const lines: string[] = [];
    let baseline = note ? 56 : 31;
    for (const paragraph of text.split("\n")) {
      if (baseline > p.height + 6) break;
      let line = "";
      for (const word of paragraph.split(" ")) {
        if (line && ctx.measureText(line + word).width > p.width - 32) {
          lines.push(line);
          baseline += 21;
          line = "";
          if (baseline > p.height + 6) break;
        }
        line += word + " ";
      }
      lines.push(line);
      baseline += 21;
    }

    if (cache.size >= 512) cache.delete(cache.keys().next().value!);
    cache.set(p.id, { width, height, note, text, lines });
    return lines;
  };
}
export function cards(
  layout: ReturnType<typeof textLayout>,
  ctx: CanvasRenderingContext2D,
  rows: Shape[],
  { c, size, dark }: View,
  preview = false,
  start = 0,
) {
  const zoom = c.zoom,
    colors = palette(dark);
  let images = 0;
  for (let i = start; i < rows.length; i++) {
    const p = rows[i]!;
    const { x, y } = screen(c, size, p),
      w = p.width * zoom,
      h = p.height * zoom;
    if (x + w < 0 || y + h < 0 || x > size.width || y > size.height) continue;
    if (p.org?.hidden) continue;
    const draw = painter(p);
    if (draw) {
      draw.paint(ctx, p, { c, size, dark });
      continue;
    }
    // The indexed batch has already drawn all backgrounds. Mask lower
    // labels with each subsequent box, including legacy shapes.
    if (!preview) ctx.clearRect(x, y, w, h);
    else {
      ctx.fillStyle = colors[p.color ?? 0]!;
      ctx.strokeStyle = dark ? "#ffffff35" : "#21302d38";
      if (w < 30 || h < 14) {
        ctx.fillRect(x, y, w, h);
        continue;
      }
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, Math.min(10 * zoom, 12));
      ctx.fill();
      ctx.stroke();
    }
    if (!p.card || zoom < 0.48) continue;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(zoom, zoom);
    ctx.beginPath();
    ctx.rect(14, 8, p.width - 28, p.height - 16);
    ctx.clip();
    if (p.card.bookmark && active) {
      drawLink(ctx, p, dark, active, images++ < 40);
      ctx.restore();
      continue;
    }
    if (p.card.file) {
      fileLabel(ctx, p, dark, p.card.file, images++ < 40);
      ctx.restore();
      continue;
    }
    const note = p.style === 2;
    if (note) {
      ctx.fillStyle = dark ? "#f6faf9" : "#152c27";
      ctx.font = "600 16px system-ui";
      ctx.fillText(p.card.title, 16, 31);
    }
    ctx.fillStyle = dark ? "#e2eae7" : "#31403d";
    ctx.font = note ? "14px system-ui" : "16px system-ui";
    let baseline = note ? 56 : 31;
    for (const line of layout(ctx, p, note)) {
      ctx.fillText(line, 16, baseline);
      baseline += 21;
    }
    ctx.restore();
  }
}
export function outline(
  ctx: CanvasRenderingContext2D,
  v: View,
  selected: Shape[],
  marquee: Rect | undefined,
  g: Guides,
  extent: Rect,
) {
  const color = v.dark ? "#66dfc1" : "#097965";
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  function box(b: Rect, fill: boolean) {
    const r = rect(b, v);
    const w = r.right - r.left,
      h = r.bottom - r.top;
    if (fill) {
      ctx.fillStyle = color + "19";
      ctx.fillRect(r.left, r.top, w, h);
    }
    ctx.strokeRect(r.left, r.top, w, h);
    return r;
  }
  if (marquee) box(marquee, true);
  else if (selected.length) {
    if (selected.length > 1 && selected.length <= 200) {
      ctx.lineWidth = 1;
      for (const p of selected) if (!p.org?.hidden) box(bounds([p]), false);
    }
    const r = box(extent, false);
    ctx.fillStyle = v.dark ? "#15191a" : "#fff";
    for (const [x, y] of Object.values(handles(r))) {
      ctx.fillRect(x! - 4, y! - 4, 8, 8);
      ctx.strokeRect(x! - 4, y! - 4, 8, 8);
    }
  }
  ctx.fillStyle = "#e15283";
  if (g.x !== undefined)
    ctx.fillRect(screen(v.c, v.size, { x: g.x, y: 0 }).x, 0, 1, v.size.height);
  if (g.y !== undefined)
    ctx.fillRect(0, screen(v.c, v.size, { y: g.y, x: 0 }).y, v.size.width, 1);
  ctx.lineWidth = 1;
}
