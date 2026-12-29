import type { Point, Shape } from "../canvas/geometry";
export const tones = [
  "#198673",
  "#4c83cf",
  "#9963c1",
  "#c37d27",
  "#d65365",
  "#85919f",
];
export const center = (b: Shape) => ({
  x: b.x + b.width / 2,
  y: b.y + b.height / 2,
});
function boundary(r: Shape, d: Point) {
  const p = center(r),
    dx = d.x - p.x,
    dy = d.y - p.y;
  const t = Math.max(
    (Math.abs(dx) * 2) / r.width,
    (Math.abs(dy) * 2) / r.height,
    1,
  );
  return { x: p.x + dx / t, y: p.y + dy / t };
}
export function route(a: Shape, b: Shape, mode: number) {
  const u = center(a),
    v = center(b),
    x = (u.x + v.x) / 2,
    y = (u.y + v.y) / 2;
  const horizontal = Math.abs(u.x - v.x) >= Math.abs(u.y - v.y);
  const controls =
    mode === 2
      ? horizontal
        ? [
            { x, y: u.y },
            { x, y: v.y },
          ]
        : [
            { x: u.x, y },
            { x: v.x, y },
          ]
      : mode === 1
        ? [{ x: x + (v.y - u.y) * 0.18, y: y - (v.x - u.x) * 0.18 }]
        : [];
  return [
    boundary(a, controls[0] ?? v),
    ...controls,
    boundary(b, controls.at(-1) ?? u),
  ];
}
export function tip(
  ctx: CanvasRenderingContext2D,
  from: Point,
  to: Point,
  r = 10,
) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  for (const d of [-0.45, 0.45])
    ctx.lineTo(to.x - r * Math.cos(angle + d), to.y - r * Math.sin(angle + d));
  ctx.fill();
}
