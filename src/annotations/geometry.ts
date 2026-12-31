import {
  append,
  defaults,
  freehand,
  sample,
  stroke,
  type Box,
  type Kind,
  type Sample,
} from "../drawing/vector";
import type { Mark } from "../native/annotations";
export type Tool =
  | "select"
  | "erase"
  | Extract<
      Kind,
      "pen" | "highlighter" | "rect" | "ellipse" | "arrow" | "sticky"
    >;
export type Brush = { tool: Tool; color: string; width: number; text: string };
export type Point = { x: number; y: number };
export function point(box: Box, rotation: number, x: number, y: number) {
  const z = Math.max(box.width, box.height) / 1000;
  const a = Math.min(box.width, Math.max(0, x - box.x)),
    b = Math.min(box.height, Math.max(0, y - box.y));
  const [u, v] =
    rotation === 90
      ? [b, box.width - a]
      : rotation === 180
        ? [box.width - a, box.height - b]
        : rotation === 270
          ? [box.height - b, a]
          : [a, b];
  return { x: u / z, y: v / z };
}
export function draft(brush: Brush, first: Point, original?: Mark) {
  const samples: Sample[] = [];
  const stamp = Date.now();
  const kind =
    brush.tool === "erase" || brush.tool === "select" ? "pen" : brush.tool;
  const vector = {
    ...defaults(kind),
    color: brush.color,
    width: brush.width,
    fill: kind === "sticky" ? "#ffefad" : "none",
  };
  return (event: PointerEvent, p: Point, tolerance: number): Mark => {
    const dx = p.x - first.x,
      dy = p.y - first.y;
    if (original) {
      const b = original.rect;
      return { ...original, rect: { ...b, x: b.x + dx, y: b.y + dy } };
    }
    const text = kind === "sticky" ? brush.text.trim() : "";
    if (freehand(kind)) {
      append(samples, sample(event, p), tolerance);
      const { box, points } = stroke(samples, brush.width);
      return { stamp, rect: box, text, vector: { ...vector, points } };
    }
    const rect = {
      x: Math.min(p.x, first.x),
      y: Math.min(p.y, first.y),
      width: Math.max(Math.abs(dx), 5),
      height: Math.max(Math.abs(dy), 5),
    };
    if (kind === "arrow")
      vector.angle =
        (Math.round((Math.atan2(dy, dx) * 180) / Math.PI) + 360) % 360;
    if (kind === "sticky") {
      rect.width = Math.max(160, rect.width);
      rect.height = Math.max(60, rect.height);
    }
    return { stamp, rect, text, vector };
  };
}
