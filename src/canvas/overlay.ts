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
export function layer(surface: HTMLElement) {
  const canvas = document.createElement("canvas");
  canvas.className = "ink";
  canvas.ariaHidden = "true";
  let active = false;
  return {
    begin(size: Size, needed: boolean) {
      if (!needed) {
        if (active) {
          canvas.remove();
          canvas.width = 1;
          active = false;
        }
        return;
      }
      if (!active) {
        surface.append(canvas);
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
      ctx.clearRect(0, 0, size.width, size.height);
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
export function cards(
  ctx: CanvasRenderingContext2D,
  rows: Shape[],
  { c, size, dark }: View,
  preview = false,
) {
  const zoom = c.zoom,
    colors = palette(dark);
  for (const p of rows) {
    const { x, y } = screen(c, size, p),
      w = p.width * zoom,
      h = p.height * zoom;
    if (x + w < 0 || y + h < 0 || x > size.width || y > size.height) continue;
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
    const note = p.style === 2;
    if (note) {
      ctx.fillStyle = dark ? "#f6faf9" : "#152c27";
      ctx.font = "600 16px system-ui";
      ctx.fillText(p.card.title, 16, 31);
    }
    ctx.fillStyle = dark ? "#e2eae7" : "#31403d";
    ctx.font = note ? "14px system-ui" : "16px system-ui";
    let baseline = note ? 56 : 31;
    for (const paragraph of p.card.text.split("\n")) {
      if (baseline > p.height + 6) break;
      let line = "";
      for (const word of paragraph.split(" ")) {
        if (line && ctx.measureText(line + word).width > p.width - 32) {
          ctx.fillText(line, 16, baseline);
          baseline += 21;
          line = "";
          if (baseline > p.height + 6) break;
        }
        line += word + " ";
      }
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
      for (const p of selected) box(bounds([p]), false);
    }
    const r = box(bounds(selected), false);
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
