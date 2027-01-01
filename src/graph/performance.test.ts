import { afterEach, it, expect, vi } from "vitest";
import { install, type Hooks } from "./Connections";
import type { BoardPort } from "../assets/bridge";
import { origin } from "../canvas/geometry";
import { network } from "./network";
vi.mock("../native/graph", () => ({
  graph: () => async () => [
    {
      id: "w",
      style: { route: 0, color: 0, width: 1, dash: 0, label: "" },
      a: { id: "a", x: 0, y: 0, width: 10, height: 10 },
      b: { id: "b", x: 50, y: 0, width: 10, height: 10 },
    },
  ],
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("doesn't start a layout worker for isolated nodes and cleans up navigation", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    {} as CanvasRenderingContext2D,
  );
  vi.stubGlobal("Worker", vi.fn());
  const canvas = document.createElement("canvas"),
    pick = vi.fn();
  const model = { nodes: [{ id: "n", title: "n", kind: "note" }], edges: [] };
  const view = network(canvas, model, true, pick);
  expect(Worker).not.toHaveBeenCalled();
  expect(canvas.dataset.layout).toBe("0");
  const right = () =>
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
  right();
  expect(pick).toHaveBeenCalledWith(model.nodes[0]);
  view.dispose();
  right();
  expect(pick).toHaveBeenCalledTimes(1);
  expect(canvas.width).toBe(1);
});
it("reuses stationary wires for selection and redraws on camera changes", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "Path2D",
    class {
      moveTo() {}
      lineTo() {}
    },
  );
  const stroke = vi.fn(),
    ctx = new Proxy(
      { stroke },
      { get: (obj, key) => Reflect.get(obj, key) ?? vi.fn() },
    );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    ctx as unknown as CanvasRenderingContext2D,
  );
  const surface = document.createElement("div");
  document.createElement("section").append(surface);
  const controller = new AbortController(),
    c = { ...origin },
    hooks: Hooks = {
      state: () => ({ c, size: { width: 500, height: 300 }, dark: false }),
      hit: () => undefined,
      clear: vi.fn(),
    };
  install(
    {
      surface,
      signal: controller.signal,
      data: { target: { workspace: "w", board: "b" } },
      schedule: vi.fn(),
    } as unknown as BoardPort,
    hooks,
  );
  hooks.paint!([]);
  await vi.advanceTimersByTimeAsync(80);
  hooks.paint!([]);
  expect(stroke).toHaveBeenCalledTimes(1);
  hooks.paint!([
    { id: "a", item: "a", x: 0, y: 0, width: 10, height: 10, z: 0 },
  ]);
  expect(stroke).toHaveBeenCalledTimes(1);
  c.x++;
  hooks.paint!([]);
  expect(stroke).toHaveBeenCalledTimes(2);
  const layer = surface.querySelector("canvas")!;
  layer.dispatchEvent(new Event("contextrestored"));
  hooks.paint!([]);
  expect(stroke).toHaveBeenCalledTimes(3);
  surface.dataset.edits = "1";
  hooks.paint!([]);
  await vi.advanceTimersByTimeAsync(80);
  hooks.paint!([]);
  expect(stroke).toHaveBeenCalledTimes(4);
  controller.abort();
  expect(surface.querySelector("canvas")).toBeNull();
});
it("culls clipped graph nodes while retaining a line crossing the viewport", () => {
  let resize!: () => void, paint!: FrameRequestCallback;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        resize = cb;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    paint = cb;
    return 1;
  });
  const terminate = vi.fn();
  let worker!: Worker;
  vi.stubGlobal(
    "Worker",
    class {
      constructor() {
        worker = this as unknown as Worker;
      }
      postMessage() {}
      terminate = terminate;
    },
  );
  const arc = vi.fn(),
    stroke = vi.fn();
  const ctx = new Proxy(
    { arc, stroke },
    { get: (o, k) => Reflect.get(o, k) ?? vi.fn() },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    ctx as unknown as CanvasRenderingContext2D,
  );
  const canvas = document.createElement("canvas");
  Object.defineProperties(canvas, {
    clientWidth: { value: 300 },
    clientHeight: { value: 220 },
  });
  const reads = vi.fn(() => "#222");
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: reads }));
  const nodes = ["a", "b", "c"].map((id) => ({ id, title: id, kind: "note" }));
  const edges = ["b", "c"].map((target) => ({
    id: target,
    source: "a",
    target,
    kind: "link" as const,
    both: 0,
    visual: 1,
    node: nodes[0]!,
  }));
  const view = network(canvas, { nodes, edges }, false, vi.fn());
  resize();
  worker.onmessage!(
    new MessageEvent("message", {
      data: {
        points: [
          { x: -700, y: 0 },
          { x: 700, y: 0 },
          { x: -600, y: 0 },
        ],
        ms: 2,
      },
    }),
  );
  view.fit(true);
  paint(0);
  expect(arc).not.toHaveBeenCalled();
  expect(stroke).toHaveBeenCalledTimes(1);
  expect(reads).not.toHaveBeenCalled();
  worker.onmessage!(
    new MessageEvent("message", {
      data: { points: [0, 40, 80].map((x) => ({ x, y: 0 })), ms: 1 },
    }),
  );
  view.select("a");
  paint(16);
  expect(reads).toHaveBeenCalledTimes(3);
  canvas.title = "Private hover label";
  view.dispose();
  expect(canvas.title).toBe("");
  expect(terminate).toHaveBeenCalledTimes(1);
  expect(worker.onmessage).toBeNull();
  expect(canvas.dataset.layout).toBeUndefined();
});
