import { expect, it, vi } from "vitest";
import { clearVectors, paintVector } from "./vector";
import {
  sample,
  stroke,
  vectorHit,
  defaults,
  append,
  type Sample,
} from "./vector";
import { dragBox } from "./gesture";
it("uses actual stylus pressure, with deterministic mouse and release fallback", () => {
  const p = { x: 14, y: 85 };
  for (const [pointerType, pressure, value] of [
    ["pen", 0, 0.5],
    ["mouse", 1, 0.5],
    ["pen", 0.93, 0.93],
    ["touch", 0.32, 0.5],
  ] as const)
    expect(sample({ pointerType, pressure } as PointerEvent, p)).toEqual({
      ...p,
      pressure: value,
    });
});
it("bounds long strokes without dropping the start, end, or pressure range", () => {
  const samples: Sample[] = [];
  for (let i = 0; i < 40000; i++)
    append(
      samples,
      { x: i + 1e10, y: i % 2, pressure: i % 2 ? 0.95 : 0.1 },
      0.15,
    );
  expect(samples.length).toBeLessThanOrEqual(2048);
  expect(samples[0]?.x).toBe(1e10);
  expect(samples.at(-1)?.x).toBe(1e10 + 39999);
  const { points } = stroke(samples, 3);
  expect(points.length).toBe(samples.length * 3);
  expect(points[2]).toBe(410);
  expect(points.at(-1)).toBe(3890);
  expect(points.every((n) => Number.isInteger(n) && n >= 0 && n <= 4095)).toBe(
    true,
  );
});
it("simplifies collinear samples and preserves reversals", () => {
  const samples: Sample[] = [];
  for (const x of [1, 2, 3, 4, 5, 4, 3, 2, 1])
    append(samples, { x, y: 10, pressure: 0.5 }, 0.2);
  expect(samples.map((x) => x.x)).toEqual([1, 5, 1]);
});
it("hits the stroke after scaling and translation, not its empty corners", () => {
  const { box, points } = stroke(
    [
      { x: 0, y: 0, pressure: 1 },
      { x: 100, y: 100, pressure: 0.5 },
    ],
    2,
  );
  const v = { ...defaults("pen"), points };
  expect(vectorHit(v, box, { x: 25, y: 25 })).toBe(true);
  expect(vectorHit(v, box, { x: 10, y: 80 })).toBe(false);
  expect(vectorHit(v, { ...box, x: 510, width: 208 }, { x: 614, y: 50 })).toBe(
    true,
  );
});
it("keeps circle aspect and rotates hit coordinates for arrows and diamonds", () => {
  const a = { x: 200, y: 250 },
    b = { x: 90, y: 200 };
  expect(dragBox(a, b, defaults("circle"), 1).box).toEqual({
    x: 90,
    y: 140,
    width: 110,
    height: 110,
  });
  expect(dragBox(a, b, defaults("arrow"), 1).vector.angle).toBe(204);
  const box = { x: 10, y: 10, width: 120, height: 120 };
  for (const kind of ["circle", "diamond", "triangle", "ellipse"] as const)
    expect(vectorHit(defaults(kind), box, { x: 12, y: 12 })).toBe(false);
  expect(
    vectorHit({ ...defaults("line"), angle: 90 }, box, { x: 70, y: 18 }),
  ).toBe(true);
  expect(
    vectorHit({ ...defaults("line"), angle: 90 }, box, { x: 18, y: 70 }),
  ).toBe(false);
});
it("reuses visible outlines and releases them on teardown", () => {
  const arc = vi.fn();
  vi.stubGlobal(
    "Path2D",
    class {
      arc = arc;
    },
  );
  const ctx = {
    translate() {},
    fill() {},
    save() {},
    restore() {},
    globalAlpha: 1,
  } as unknown as CanvasRenderingContext2D;
  const box = { x: 10, y: 10, width: 40, height: 40 };
  const vectors = Array.from({ length: 600 }, () => ({
    ...defaults("pen"),
    points: [1000, 1000, 1500],
  }));
  try {
    for (let frame = 0; frame < 2; frame++)
      for (const v of vectors) paintVector(ctx, v, box);
    expect(arc).toHaveBeenCalledTimes(600);
    paintVector(ctx, vectors[0]!, { ...box, width: 50 });
    expect(arc).toHaveBeenCalledTimes(601);
    clearVectors();
    paintVector(ctx, vectors[1]!, box);
    expect(arc).toHaveBeenCalledTimes(602);
  } finally {
    clearVectors();
    vi.unstubAllGlobals();
  }
});
