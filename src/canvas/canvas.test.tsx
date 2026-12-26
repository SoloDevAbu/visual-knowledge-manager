import { textLayout, layer as ink } from "./overlay";
import { it, expect, vi, afterEach } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { boardData } from "../data/canvas";
import {
  fit,
  origin,
  pan,
  screen,
  world,
  zoomAt,
  viewport,
  type Shape,
} from "./geometry";
import { Scene, WindowLoader } from "./scene";
import { backingSize } from "./renderer";
const size = { width: 801, height: 611 };
const mouse = { x: 103.75, y: 587.12 };
const p = { x: 0, y: 0, id: "a", item: "i", z: 0, width: 100, height: 50 };
it("keeps the cursor anchored through zoom reversals at large coordinates", () => {
  for (const x of [0, -1e12, 1e12]) {
    const initial = { ...origin, x, y: -x };
    let c = initial;
    const anchor = world(c, size, mouse);
    for (let i = 0; i < 250; i++) {
      c = zoomAt(c, size, 1.25, mouse);
      expect(world(c, size, mouse).x).toBeCloseTo(anchor.x, 3);
      expect(screen(c, size, anchor).y).toBeCloseTo(mouse.y, 3);
      c = zoomAt(c, size, 0.8, mouse);
    }
    expect(c.x).toBeCloseTo(initial.x, 4);
    expect(c.y).toBeCloseTo(initial.y, 4);
  }
});
it("bounds camera, fit, screen pixels and pan", () => {
  const c = fit(origin, size, { left: -1e12, right: 2e12, top: 0, bottom: 1 });
  expect(viewport(c, size).left).toBeLessThan(-1e12);
  expect(viewport(c, size).right).toBeGreaterThan(2e12);
  expect(zoomAt(origin, size, 1e40, mouse).zoom).toBe(64);
  expect(zoomAt(origin, size, 0, mouse).zoom).toBe(1e-10);
  expect(pan(c, 1e15, 0).x).toBe(-3e12);
  expect(fit(c, size, null)).toEqual(origin);
  expect(backingSize(size, 2)).toEqual({ width: 1602, height: 1222 });
  expect(backingSize({ width: 8000, height: 4000 }, 3).width).toBe(4096);
});
it("deduplicates cell hits and preserves the exact stack including spanning shapes", () => {
  const scene = new Scene();
  const bounds = viewport(origin, size);
  scene.reset(bounds);
  for (const node of [
    p,
    { ...p, x: -1e8, width: 2e8, id: "c", z: -1 },
    { ...p, id: "b" },
    { ...p, id: "off", x: 401 },
  ])
    scene.add(node);
  expect(scene.visible(bounds).map((n) => n.id)).toEqual(["c", "a", "b"]);
  scene.reset({ ...bounds, left: 200, right: 300 });
  expect(scene.size).toBe(1);
});
it("discards stale responses, reuses overlap and releases partial windows", async () => {
  const first = deferred<Shape[]>();
  const last = deferred<Shape[]>();
  const fetch = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce([p])
    .mockReturnValueOnce(last.promise);
  const draw = vi.fn();
  const loader = new WindowLoader(fetch, draw, vi.fn());
  const bounds = viewport(origin, size);
  const second = viewport(pan(origin, 500, 0), size);
  loader.update(second, second);
  loader.update(bounds, bounds);
  first.resolve([{ ...p, id: "stale" }]);
  await vi.waitFor(() => expect(loader.scene.size).toBe(1));
  expect(loader.scene.visible(bounds)).toEqual([p]);
  loader.update(bounds, bounds);
  expect(fetch).toHaveBeenCalledTimes(2);
  loader.update(second, second);
  expect(fetch.mock.calls[2]?.[0].exclude).toEqual(bounds);
  loader.dispose();
  last.resolve([p]);
  await last.promise;
  expect(draw).toHaveBeenCalledTimes(1);
  expect(loader.scene.size).toBe(0);
});
afterEach(() => {
  clearMocks();
  vi.unstubAllGlobals();
});
it("serializes pending camera updates before an immediate reopen, independent of preferences", async () => {
  vi.stubGlobal("isTauri", true);
  let stored = origin;
  const gate = deferred<void>();
  const saved: number[] = [];
  mockIPC(async (_, args) => {
    const request = JSON.parse((args as { request: string }).request);
    if (request.op === "camera") return stored;
    if (request.op !== "saveCamera") throw Error("unexpected request");
    saved.push(request.camera.x);
    await gate.promise;
    if (request.camera.revision !== stored.revision) throw "conflict";
    stored = { ...request.camera, revision: stored.revision + 1 };
    return stored.revision;
  });
  const ref = { workspace: "a".repeat(32), board: "b".repeat(32) };
  const data = boardData(ref, true);
  await data.read();
  const saving = data.save({ ...origin, x: 1 });
  void data.save({ ...origin, x: 2 });
  void data.save({ ...origin, x: 3 });
  const restore = boardData(ref, true).read();
  gate.resolve();
  await saving;
  expect((await restore).x).toBe(3);
  expect(saved).toEqual([1, 3]);
  await expect(data.save({ ...origin, x: 4 })).resolves.toBeUndefined();
});
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
it("prioritizes the exact viewport after overscan saturates the scene", async () => {
  const view = viewport(origin, size);
  const outer = viewport(origin, size, 160);
  let offset = 0;
  const loader = new WindowLoader(
    async (q) => {
      if (q.bounds === view) return [p];
      return Array.from({ length: q.limit }, () => ({
        ...p,
        x: 450,
        id: String(offset++),
      }));
    },
    () => {},
    () => {
      throw Error("load failed");
    },
  );
  loader.update(view, outer);
  await vi.waitFor(() => expect(loader.limited).toBe(true));
  expect(loader.scene.size).toBe(12000);
  loader.update(view, outer);
  await vi.waitFor(() => expect(loader.scene.visible(view)).toEqual([p]));
  loader.dispose();
});

it("reuses stack order while panning and invalidates it on edits", () => {
  const scene = new Scene(),
    r = viewport(origin, size);
  scene.reset(r);
  const read = vi.fn(() => 5);
  scene.add({
    ...p,
    get z() {
      return read();
    },
  });
  scene.add({ ...p, id: "b" });
  expect(scene.visible(r).map((q) => q.id)).toEqual(["b", "a"]);
  read.mockClear();
  scene.visible({ ...r, left: r.left + 1 });
  expect(read).not.toHaveBeenCalled();
  scene.add({ ...p, id: "b", z: 20 });
  expect(scene.visible(r).map((q) => q.id)).toEqual(["a", "b"]);
  scene.remove("b");
  expect(scene.visible(r)).toHaveLength(1);
  scene.clear();
  expect(scene.visible(r)).toHaveLength(0);
});

it("refills saturated overlaps without retaining low layers at the expense of higher hits", async () => {
  const first = viewport(origin, size),
    second = { ...first, right: first.right + 1 };
  let refills = 0;
  const loader = new WindowLoader(
    async (q) => {
      if (q.bounds === first) return [p];
      if (!q.after && !q.exclude) refills++;
      const z = q.after?.[0] ?? 12001;
      return Array.from({ length: 100 }, (_, i) => ({
        ...p,
        z: z - i - 1,
        id: String(z - i - 1),
      }));
    },
    () => {},
    () => {
      throw Error("load failed");
    },
  );
  loader.update(first, first);
  await vi.waitFor(() => expect(loader.scene.size).toBe(1));
  loader.update(second, second);
  await vi.waitFor(() => expect(loader.limited).toBe(true));
  expect(refills).toBe(1);
  expect(loader.scene.visible(second)[0]?.z).toBe(1);
  loader.dispose();
});

it("bounds wrap caching and invalidates it only on layout inputs", () => {
  const layout = textLayout();
  const ctx = {
    measureText: vi.fn(() => ({ width: 60 })),
  } as unknown as CanvasRenderingContext2D;
  const note = {
    ...p,
    height: 100,
    card: { title: "T", text: "one two three", revision: 1 },
  };
  const lines = layout(ctx, note, true);
  expect(layout(ctx, { ...note, x: 100 }, true)).toBe(lines);
  expect(ctx.measureText).toHaveBeenCalledTimes(2);
  expect(layout(ctx, { ...note, width: 80 }, true)).not.toBe(lines);
  expect(
    layout(ctx, { ...note, card: { ...note.card, text: "changed" } }, true),
  ).toEqual(["changed "]);
  const old = layout(ctx, note, true);
  for (let i = 0; i < 513; i++) layout(ctx, { ...note, id: String(i) }, true);
  expect(layout(ctx, note, true)).not.toBe(old);
});

it("clears the previous damage with handle padding and releases both overlays", () => {
  const host = document.createElement("div");
  const ctx = { clearRect: vi.fn(), setTransform: vi.fn() };
  const mock = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  try {
    const top = ink(host, true),
      base = ink(host);
    top.begin(size, true, { left: 20, top: 20, right: 60, bottom: 60 });
    top.begin(size, true);
    expect(ctx.clearRect).toHaveBeenLastCalledWith(12, 12, 56, 56);
    base.begin(size, true);
    expect(host.lastElementChild?.hasAttribute("data-feedback")).toBe(true);
    top.dispose();
    base.dispose();
    expect(host.children).toHaveLength(0);
  } finally {
    mock.mockRestore();
  }
});
