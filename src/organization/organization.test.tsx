import { it, expect, vi } from "vitest";
import type { Shape } from "../canvas/geometry";
import { layout, type Mode } from "./layout";
import { addTo, dissolve, fold, hit, wrap } from "./container";
import { minimap, projection } from "./minimap";
import { arrange } from "./arrange";
import type { Advanced } from "../canvas/advanced";

const a = { id: "a", item: "a", x: 10, y: 10, z: 1, width: 120, height: 70 };
const b = { ...a, id: "b", item: "b", x: 250, z: 2, width: 180 };
const c = { ...a, id: "c", item: "c", y: 180, z: 3 };
it("restores prior groups and nested collapse state when a parent is dissolved", () => {
  const group = wrap(
    [a, b].map((p) => ({ ...p, cluster: "pair" })),
    "group",
    "Inner",
    a,
    4,
    1,
  );
  const child = group.at(-1)!;
  const frame = wrap([...fold(group, child), c], "frame", "Design", a, 5, 2);
  const root = frame.at(-1)!;
  expect(frame.every((p) => p.cluster === root.id)).toBe(true);
  expect(frame[0]?.org?.path).toEqual([root.id, child.id]);
  const collapsed = fold(frame, root);
  expect(collapsed.slice(0, -1).every((p) => p.org?.hidden)).toBe(true);
  const expanded = fold(collapsed, collapsed.at(-1)!);
  expect(expanded[0]?.org?.hidden).toBe(true);
  expect(expanded[2]?.org?.hidden).toBe(false);
  const remaining = dissolve(expanded, root);
  expect(remaining[0]?.cluster).toBe(child.id);
  expect(remaining[3]?.cluster).toBeNull();
  const restored = dissolve(remaining, child);
  expect(restored[0]?.org?.hidden).toBe(false);
  expect(restored[0]?.cluster).toBe("pair");
  expect(restored[1]?.cluster).toBe("pair");
});
it("expands existing frames, validates paths and preserves backgrounds as click-through", () => {
  const frame = wrap([a], "section", "Sections", a, 4, 1);
  const root = frame.at(-1)!;
  const result = addTo([...frame, b], root);
  expect(result[1]!.width).toBeGreaterThan(430);
  expect(result[2]!.org?.path).toEqual([root.id]);
  expect(hit(root, { x: root.x + 16, y: root.y + 10 })).toBe(true);
  expect(hit(root, { x: 20, y: 20 })).toBe(false);
  expect(() =>
    wrap([{ ...a, org: { path: ["a"] } }], "frame", "A", a, 5, 2),
  ).toThrow(/path/);
  expect(() =>
    wrap([{ ...a, org: { path: ["missing"] } }], "frame", "A", a, 5, 2),
  ).toThrow(/whole/);
  expect(() =>
    wrap([{ ...a, org: { locked: true } }], "frame", "A", a, 5, 2),
  ).toThrow(/Unlock/);
  let rows: Shape[] = [a];
  for (let i = 0; i < 16; i++) rows = wrap(rows, "frame", "F", a, 5, 2);
  expect(() => wrap(rows, "frame", "F", a, 5, 2)).toThrow(/16/);
});
it("maps a large world position into a padded, aspect-preserving overview and back", () => {
  const view = projection({
    left: 1e10,
    right: 1e10 + 8000,
    top: -400,
    bottom: 600,
  });
  const p = { x: 1e10, y: 100 };
  expect(view.project(p)).toEqual({ x: 8, y: 54 });
  expect(view.world(view.project(p))).toEqual(p);
});
it("arranges connected components without mutating or splitting grouped elements", () => {
  const edges = [
    { source: "a", target: "b" },
    { source: "b", target: "a" },
    { source: "c", target: "a" },
  ];
  for (const mode of [
    "tree",
    "mind",
    "hierarchy",
    "grid",
    "horizontal",
    "vertical",
  ] as Mode[]) {
    const rows = [a, b, c];
    const result = layout({ rows, edges, mode, spacing: 35 });
    expect(result).toEqual(layout({ rows, edges, mode, spacing: 35 }));
    expect(new Set(result.map((p) => p.x + "," + p.y)).size).toBe(3);
    if (mode === "tree") expect(result[2]!.y).toBeLessThan(result[0]!.y);
  }
  const rows = [{ ...a, cluster: "x" }, { ...b, cluster: "x" }, c];
  const result = layout({ rows, edges, mode: "horizontal", spacing: 35 });
  expect(result[1]!.x - result[0]!.x).toBe(240);
  expect(result[2]!.x).toBe(465);
  expect(
    layout({ rows: [a, b], edges, mode: "left", spacing: 0, anchor: "b" })[0]
      ?.x,
  ).toBe(250);
});
it("refuses a layout when only one movable group remains", async () => {
  const rows = [
    { ...a, org: { locked: true }, cluster: "x" },
    { ...b, cluster: "x" },
    c,
  ];
  await expect(
    arrange({} as Advanced, rows, "grid", 25, "", new AbortController().signal),
  ).rejects.toThrow(/unlocked/);
});

it("reprojects the current camera without querying on pan, and releases queued map work", async () => {
  vi.useFakeTimers();
  const draw = vi.fn();
  const context = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue({
      fillRect: draw,
      clearRect: vi.fn(),
      scale: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
  try {
    const root = document.createElement("div"),
      surface = document.createElement("div");
    root.append(surface);
    const map = vi.fn(async () => [a, b, c]);
    const camera = { x: 0, y: 0, zoom: 2 };
    const tile = minimap(
      {
        surface,
        map,
        state: () => ({ c: camera, size: { width: 240, height: 140 } }),
        data: {
          extent: async () => ({ left: 0, right: 1000, top: 0, bottom: 700 }),
        },
      } as unknown as Advanced,
      vi.fn(),
    );
    await vi.advanceTimersByTimeAsync(5);
    for (let i = 0; i < 30; i++) {
      camera.x += 8;
      tile.paint();
    }
    expect(map).toHaveBeenCalledTimes(1);
    expect(draw).toHaveBeenCalledTimes(3);
    for (let i = 0; i < 20; i++) {
      surface.dataset.edits = String(i);
      tile.paint();
    }
    await vi.advanceTimersByTimeAsync(200);
    expect(map).toHaveBeenCalledTimes(2);
    const bitmap = root.querySelector("canvas")!;
    surface.dataset.edits = "21";
    tile.paint();
    tile.dispose();
    expect(root.querySelector("canvas")).toBeNull();
    expect(bitmap.width).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(map).toHaveBeenCalledTimes(2);
  } finally {
    context.mockRestore();
    vi.useRealTimers();
  }
});
