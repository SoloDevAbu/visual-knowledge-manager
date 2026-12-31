import { getStroke } from "perfect-freehand";
import type { Point, Shape, Size } from "../canvas/geometry";
import type { View } from "../canvas/overlay";

export type Box = Point & Size;
export type Kind =
  | "pen"
  | "pencil"
  | "highlighter"
  | "rect"
  | "round"
  | "ellipse"
  | "circle"
  | "triangle"
  | "diamond"
  | "line"
  | "arrow"
  | "sticky";
export type Vector = {
  kind: Kind;
  color: string;
  fill: string;
  width: number;
  opacity: number;
  dash: 0 | 1 | 2;
  angle: number;
  // Packed xy-pressure triplets relative to the placement's world-space box.
  points?: number[];
};
export type Sample = Point & { pressure: number };
export function freehand(kind: Kind) {
  return kind === "pen" || kind === "pencil" || kind === "highlighter";
}
export function defaults(kind: Kind): Vector {
  const marker = kind === "highlighter",
    sticky = kind === "sticky",
    pencil = kind === "pencil";
  return {
    kind,
    color: marker ? "#f9be27" : sticky ? "#d8b943" : "#198673",
    fill: sticky
      ? "#ffea97"
      : freehand(kind) || kind === "line" || kind === "arrow"
        ? "none"
        : "#d4ede6",
    width: marker ? 20 : pencil ? 2 : kind === "pen" ? 4 : sticky ? 1 : 2,
    opacity: marker ? 38 : pencil ? 75 : 100,
    angle: 0,
    dash: 0,
  };
}

export function sample(event: PointerEvent, p: Point): Sample {
  return {
    x: p.x,
    y: p.y,
    pressure:
      event.pointerType === "pen" && event.pressure > 0
        ? Math.min(1, event.pressure)
        : 0.5,
  };
}

// Replace near-collinear samples within a screen-space tolerance. Preserve
// pressure extrema and direction reversals. Long strokes decimate in place.
export function append(rows: Sample[], p: Sample, tolerance: number) {
  const n = rows.length,
    b = rows[n - 1],
    a = rows[n - 2];
  if (
    a &&
    b &&
    Math.abs(a.pressure - b.pressure) < 0.035 &&
    Math.abs(p.pressure - b.pressure) < 0.035
  ) {
    const dx = p.x - a.x,
      dy = p.y - a.y;
    const forward = (b.x - a.x) * (p.x - b.x) + (b.y - a.y) * (p.y - b.y);
    if (
      forward >= 0 &&
      Math.abs((b.x - a.x) * dy - (b.y - a.y) * dx) <=
        tolerance * Math.hypot(dx, dy)
    ) {
      rows[n - 1] = p;
      return;
    }
  }
  if (n >= 2048) {
    for (let i = 1; i < 1024; i++) rows[i] = rows[2 * i]!;
    rows[1024] = b!;
    rows.length = 1025;
  }
  rows.push(p);
}
const units = 4095;
export function stroke(samples: Sample[], penWidth: number) {
  if (!samples.length) throw Error("A stroke needs at least one point.");
  const rows =
    samples.length <= 2048
      ? samples
      : Array.from(
          { length: 2048 },
          (_, i) => samples[Math.round(((samples.length - 1) * i) / 2047)]!,
        );
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const { x, y } of rows) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  const box = {
    x: left - penWidth,
    y: top - penWidth,
    width: right - left + 2 * penWidth,
    height: bottom - top + 2 * penWidth,
  };
  const points: number[] = [];
  for (const p of rows)
    points.push(
      Math.round(((p.x - box.x) * units) / box.width),
      Math.round(((p.y - box.y) * units) / box.height),
      Math.round(p.pressure * units),
    );
  return { box, points };
}

function unpack(points: number[], w: number, h: number) {
  const rows: number[][] = [];
  for (let i = 0; i < points.length; i += 3)
    rows.push([
      (points[i]! / units - 0.5) * w,
      (points[i + 1]! / units - 0.5) * h,
      points[i + 2]! / units,
    ]);
  return rows;
}
// LRU for immutable vector values. Cap by points as well as object count.
type Tile = { w: number; h: number; cost: number; path: Path2D };
const cache = new Map<Vector, Tile>();
let weight = 0;
export function clearVectors() {
  cache.clear();
  weight = 0;
}
function ink(v: Vector, w: number, h: number) {
  const prev = cache.get(v);
  if (prev) {
    cache.delete(v);
    if (prev.w === w && prev.h === h) {
      cache.set(v, prev);
      return prev.path;
    }
    weight -= prev.cost;
  }
  const samples = unpack(v.points!, w, h),
    path = new Path2D();
  const cost = samples.length;
  if (cost === 1)
    path.arc(samples[0]![0]!, samples[0]![1]!, v.width * 0.5, 0, 2 * Math.PI);
  else {
    const outline = getStroke(samples, {
      size: v.width,
      thinning: v.kind === "highlighter" ? 0 : 0.68,
      simulatePressure: false,
      last: true,
      streamline: 0.35,
      smoothing: 0.5,
    });
    const start = outline[0];
    if (start) {
      path.moveTo(...start);
      for (let i = 1; i < outline.length; i++) {
        const p = outline[i]!,
          q = outline[(i + 1) % outline.length]!;
        path.quadraticCurveTo(...p, (p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
      }
      path.closePath();
    }
  }
  // A 1,148-object mixed viewport contains ~574 distinct paths. Avoid
  // evicting the next frame's visible paths in scan order.
  while (cache.size >= 1024 || weight + cost > 65536) {
    const first = cache.keys().next().value!;
    weight -= cache.get(first)!.cost;
    cache.delete(first);
  }
  cache.set(v, { w, h, cost, path });
  weight += cost;
  return path;
}
function dimensions(v: Vector, box: Box) {
  const angle = (v.angle * Math.PI) / 180,
    cos = Math.cos(angle),
    sin = Math.sin(angle);
  const width = box.width,
    height = box.height;
  const border = Math.min(width / 2, height / 2, v.width);
  const w = width - border,
    h = height - border;
  const line = v.kind === "line" || v.kind === "arrow";
  const factor =
    v.kind === "circle"
      ? 1
      : Math.min(
          width / (width * Math.abs(cos) + height * Math.abs(sin)),
          height / (height * Math.abs(cos) + width * Math.abs(sin)),
        );
  const rx = line
    ? Math.min(w / Math.abs(cos), h / Math.abs(sin)) / 2
    : v.kind === "circle"
      ? Math.min(w, h) / 2
      : (w * factor) / 2;
  return {
    angle,
    cos,
    sin,
    rx,
    ry: v.kind === "circle" ? rx : (h * factor) / 2,
    border,
    line,
    factor,
  };
}
export function paintVector(
  ctx: CanvasRenderingContext2D,
  v: Vector,
  box: Box,
  text = "",
  dark = false,
) {
  const { angle, rx, ry, border, line, factor } = dimensions(v, box);
  ctx.save();
  ctx.translate(box.x + box.width / 2, box.y + box.height / 2);
  ctx.globalAlpha *= v.opacity / 100;
  if (angle) ctx.rotate(angle);
  if (v.points) {
    if (factor !== 1) ctx.scale(factor, factor);
    ctx.fillStyle = v.color;
    ctx.fill(ink(v, box.width, box.height));
    ctx.restore();
    return;
  }
  ctx.strokeStyle = v.color;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.lineWidth = border;
  ctx.setLineDash(
    v.dash === 1
      ? [border * 4, border * 3]
      : v.dash === 2
        ? [0.1, border * 2.5]
        : [],
  );
  ctx.beginPath();
  switch (v.kind) {
    case "line":
    case "arrow": {
      ctx.moveTo(-rx, 0);
      ctx.lineTo(rx, 0);
      if (v.kind === "arrow") {
        const head = Math.min(rx * 0.75, 8 + border * 2, ry * 1.8);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(rx - head, -head * 0.5);
        ctx.lineTo(rx, 0);
        ctx.lineTo(rx - head, head * 0.5);
      }
      break;
    }
    case "ellipse":
    case "circle":
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      break;
    case "triangle":
      ctx.moveTo(0, -ry);
      ctx.lineTo(rx, ry);
      ctx.lineTo(-rx, ry);
      ctx.closePath();
      break;
    case "diamond":
      ctx.moveTo(0, -ry);
      ctx.lineTo(rx, 0);
      ctx.lineTo(0, ry);
      ctx.lineTo(-rx, 0);
      ctx.closePath();
      break;
    case "rect":
      ctx.rect(-rx, -ry, rx * 2, ry * 2);
      break;
    default:
      ctx.roundRect(
        -rx,
        -ry,
        rx * 2,
        ry * 2,
        Math.min(rx, ry, v.kind === "sticky" ? 4 : 14),
      );
  }
  if (!line && v.fill !== "none") {
    ctx.fillStyle = v.fill;
    ctx.fill();
  }
  ctx.stroke();
  if (text && !line && rx > 16 && ry > 10) {
    ctx.clip();
    const fill = parseInt(v.fill.slice(1), 16);
    const light =
      v.fill === "none"
        ? dark
        : (fill >> 16) * 299 + ((fill >> 8) & 255) * 587 + (fill & 255) * 114 <
          137000;
    ctx.fillStyle = light ? "#ffffff" : "#1b2e2c";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "500 16px system-ui";
    const width =
      rx * (v.kind === "triangle" || v.kind === "diamond" ? 1.1 : 1.75);
    const lines: string[] = [];
    for (const paragraph of text.split("\n")) {
      let row = "";
      for (const word of paragraph.split(" ")) {
        const next = row ? row + " " + word : word;
        if (row && ctx.measureText(next).width > width) {
          lines.push(row);
          row = word;
        } else row = next;
      }
      lines.push(row);
      if (lines.length * 21 > ry * 2) break;
    }
    let y =
      Math.max(-ry + 12, -(lines.length - 1) * 10.5) +
      (v.kind === "triangle" ? ry * 0.33 : 0);
    for (const value of lines) {
      ctx.fillText(value, 0, y, width);
      y += 21;
    }
  }
  ctx.restore();
}

export function vectorHit(v: Vector, b: Box, p: Point, radius = 3) {
  const { cos, sin, rx, ry, line, factor } = dimensions(v, b);
  const dx = p.x - b.x - b.width / 2,
    dy = p.y - b.y - b.height / 2;
  const x = dx * cos + dy * sin,
    y = dy * cos - dx * sin;
  const r = radius + v.width * 0.5;
  if (v.points) {
    const pts = v.points;
    let a = 0,
      d = 0;
    for (let i = 0; i < pts.length; i += 3) {
      const u = (pts[i]! / units - 0.5) * b.width * factor,
        t = (pts[i + 1]! / units - 0.5) * b.height * factor;
      if (i === 0) {
        a = u;
        d = t;
      }
      const vx = u - a,
        vy = t - d;
      const f = Math.max(
        0,
        Math.min(1, ((x - a) * vx + (y - d) * vy) / (vx * vx + vy * vy || 1)),
      );
      if ((x - a - f * vx) ** 2 + (y - d - f * vy) ** 2 <= r * r) return true;
      a = u;
      d = t;
    }
    return false;
  }
  if (line) return Math.abs(x) <= rx + r && Math.abs(y) <= r;
  const a = Math.abs(x) / (rx + r),
    d = y / (ry + r);
  if (v.kind === "ellipse" || v.kind === "circle") return a * a + d * d <= 1;
  if (v.kind === "diamond") return a + Math.abs(d) <= 1;
  if (v.kind === "triangle") return d <= 1 && 2 * a <= d + 1;
  return a <= 1 && Math.abs(d) <= 1;
}
export function hit(p: Shape, world: Point) {
  return !!p.vector && vectorHit(p.vector, p, world);
}
export function paint(ctx: CanvasRenderingContext2D, p: Shape, v: View) {
  const z = v.c.zoom;
  ctx.save();
  ctx.translate(
    (p.x - v.c.x) * z + v.size.width / 2,
    (p.y - v.c.y) * z + v.size.height / 2,
  );
  ctx.scale(z, z);
  paintVector(
    ctx,
    p.vector!,
    { x: 0, y: 0, width: p.width, height: p.height },
    z >= 0.4 ? p.card?.text : "",
    v.dark,
  );
  ctx.restore();
}
