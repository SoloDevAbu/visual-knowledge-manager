import type { Edge, Item } from "../native/graph";
import type { Point } from "../canvas/geometry";
import { tip } from "./paths";
export const kinds: Record<string, string> = {
  note: "#208575",
  text: "#6884cf",
  bookmark: "#c68130",
  file: "#9965bf",
  missing: "#a3a6ad",
};
export type Model = { nodes: Item[]; edges: Edge[] };
export function network(
  canvas: HTMLCanvasElement,
  model: Model,
  cluster: boolean,
  pick: (n: Item) => void,
) {
  const ctx = canvas.getContext("2d")!,
    nodes = model.nodes;
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const lines = model.edges.flatMap((e) => {
    const a = index.get(e.source),
      b = index.get(e.target);
    return a === undefined || b === undefined ? [] : [{ a, b, e }];
  });
  const worker = lines.length
    ? new Worker(new URL("./layoutWorker.ts", import.meta.url), {
        type: "module",
      })
    : undefined;
  const controller = new AbortController(),
    opts = { signal: controller.signal };
  let pts: Point[] = [],
    z = 1,
    x = 0,
    y = 0,
    width = 0,
    height = 0,
    frame = 0,
    hover = -1,
    current = "",
    drag: { p: Point; i: number } | undefined;
  const project = (p: Point) => ({ x: p.x * z + x, y: p.y * z + y });
  function draw() {
    frame = 0;
    ctx.clearRect(0, 0, width, height);
    if (!pts.length) return;
    // Resolve each theme token only on demand and at most once per frame.
    const colors = getComputedStyle(canvas);
    let inkColor, base, accent;
    const positions = pts.map(project);
    const focus = hover >= 0 ? hover : index.get(current);
    for (const { a, b, e } of lines) {
      const u = positions[a]!,
        v = positions[b]!;
      // A segment with both endpoints offscreen may still cross the view.
      if (
        (u.x < -16 && v.x < -16) ||
        (u.y < -16 && v.y < -16) ||
        (u.x > width + 16 && v.x > width + 16) ||
        (u.y > height + 16 && v.y > height + 16)
      )
        continue;
      const hot = focus === a || focus === b;
      ctx.strokeStyle = ctx.fillStyle = hot
        ? (accent ??= colors.getPropertyValue("--accent"))
        : "#899e9f";
      ctx.globalAlpha = hot ? 0.95 : focus === undefined ? 0.58 : 0.2;
      ctx.lineWidth = hot ? 2 : 1.3;
      ctx.setLineDash(e.kind === "mention" ? [5, 4] : []);
      ctx.beginPath();
      ctx.moveTo(u.x, u.y);
      ctx.lineTo(v.x, v.y);
      ctx.stroke();
      const r = Math.hypot(u.x - v.x, u.y - v.y);
      if (r > 26 && (z > 0.32 || hot)) {
        const inset = (a: Point, b: Point) => ({
          x: a.x + (13 * (b.x - a.x)) / r,
          y: a.y + (13 * (b.y - a.y)) / r,
        });
        tip(ctx, u, inset(v, u), 9);
        if (e.both) tip(ctx, v, inset(u, v), 9);
      }
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
    ctx.textAlign = "center";
    for (let j = 0; j <= nodes.length; j++) {
      const i = j === nodes.length ? hover : j;
      if (i < 0) break;
      const p = positions[i]!;
      if (p.x < -72 || p.x > width + 72 || p.y < -52 || p.y > height + 20)
        continue;
      const n = nodes[i]!,
        hot = i === hover || n.id === current;
      const ink = kinds[n.kind] ?? "#888";
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(
        p.x,
        p.y,
        hot ? 12 : Math.max(4, Math.min(10, z * 14)),
        0,
        Math.PI * 2,
      );
      ctx.fill();
      if (hot) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = ink;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 16, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (!hot && z < 0.64) continue;
      ctx.font = (hot ? "600 " : "500 ") + "12px system-ui";
      const label = n.title.length > 20 ? n.title.slice(0, 19) + "…" : n.title;
      ctx.lineWidth = 4;
      ctx.strokeStyle = base ??= colors.getPropertyValue("--base");
      ctx.strokeText(label, p.x, p.y + 33, 132);
      ctx.fillStyle = inkColor ??= colors.getPropertyValue("--ink");
      ctx.fillText(label, p.x, p.y + 33, 132);
    }
  }
  function queue() {
    if (!controller.signal.aborted) frame ||= requestAnimationFrame(draw);
  }
  function fit(reset = false) {
    if (!pts.length) return;
    const xs = pts.map((p) => p.x),
      ys = pts.map((p) => p.y),
      l = Math.min(...xs),
      t = Math.min(...ys),
      r = Math.max(...xs),
      b = Math.max(...ys);
    z = reset
      ? 1
      : Math.max(
          0.02,
          Math.min(
            1.4,
            (width - 50) / (r - l + 130),
            (height - 60) / (b - t + 75),
          ),
        );
    x = width / 2 - (z * (l + r)) / 2;
    y = height / 2 - (z * (t + b)) / 2 - 12;
    queue();
  }
  const observer = new ResizeObserver(() => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const d = Math.min(devicePixelRatio, 4096 / Math.max(width, height));
    canvas.width = width * d;
    canvas.height = height * d;
    ctx.scale(d, d);
    fit();
  });
  observer.observe(canvas);
  if (!worker) {
    // No edges means no components to discover. Preserve isolated-node spacing.
    const side = Math.ceil(Math.sqrt(nodes.length));
    pts = nodes.map((_, i) => ({
      x: (i % side) * (cluster ? 230 : 170),
      y: Math.floor(i / side) * (cluster ? 200 : 108),
    }));
    canvas.dataset.layout = "0";
  } else {
    worker.onmessage = ({ data }) => {
      pts = data.points;
      canvas.dataset.layout = String(data.ms);
      fit();
    };
    worker.onerror = () => {
      canvas.dataset.layout = "fallback";
      pts = nodes.map((_, i) => ({
        x: (i % 10) * 160,
        y: Math.floor(i / 10) * 90,
      }));
      fit();
    };
    worker.postMessage({
      size: nodes.length,
      pairs: lines.map(({ a, b }) => [a, b]),
      cluster,
    });
  }
  function hit(p: Point) {
    return pts.findIndex(
      (t) => Math.hypot(t.x * z + x - p.x, t.y * z + y - p.y) < 16,
    );
  }
  function zoom(p: Point, f: number) {
    const k = Math.max(0.02, Math.min(6, z * f));
    x = p.x + ((x - p.x) * k) / z;
    y = p.y + ((y - p.y) * k) / z;
    z = k;
    queue();
  }
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      zoom({ x: e.offsetX, y: e.offsetY }, Math.exp(-e.deltaY * 0.002));
    },
    { ...opts, passive: false },
  );
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      const p = { x: e.offsetX, y: e.offsetY },
        i = hit(p);
      drag = { p, i };
      canvas.setPointerCapture(e.pointerId);
      if (i >= 0) pick(nodes[i]!);
    },
    opts,
  );
  canvas.addEventListener(
    "pointermove",
    (e) => {
      const p = { x: e.offsetX, y: e.offsetY };
      if (drag) {
        const dx = p.x - drag.p.x,
          dy = p.y - drag.p.y,
          pt = pts[drag.i];
        if (pt) {
          pt.x += dx / z;
          pt.y += dy / z;
        } else {
          x += dx;
          y += dy;
        }
        drag.p = p;
        queue();
      } else {
        const i = hit(p);
        if (i !== hover) {
          hover = i;
          canvas.title = nodes[i]
            ? nodes[i]!.kind + " · " + nodes[i]!.title
            : "";
          canvas.style.cursor = i >= 0 ? "pointer" : "grab";
          queue();
        }
      }
    },
    opts,
  );
  canvas.addEventListener(
    "lostpointercapture",
    () => {
      drag = undefined;
    },
    opts,
  );
  canvas.addEventListener(
    "pointerleave",
    () => {
      hover = -1;
      queue();
    },
    opts,
  );
  canvas.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "+" || e.key === "-")
        zoom({ x: width / 2, y: height / 2 }, e.key === "+" ? 1.25 : 0.8);
      else if (e.key.startsWith("Arrow") && nodes.length) {
        const step = ["ArrowRight", "ArrowDown"].includes(e.key) ? 1 : -1;
        pick(
          nodes[
            ((index.get(current) ?? (step > 0 ? -1 : 0)) +
              nodes.length +
              step) %
              nodes.length
          ]!,
        );
      } else return;
      e.preventDefault();
    },
    opts,
  );
  return {
    fit,
    select(id: string) {
      current = id;
      queue();
    },
    dispose() {
      controller.abort();
      if (worker) {
        worker.onmessage = worker.onerror = null;
        worker.terminate();
      }
      observer.disconnect();
      cancelAnimationFrame(frame);
      canvas.width = canvas.height = 1;
      canvas.removeAttribute("title");
      canvas.style.cursor = "";
      delete canvas.dataset.layout;
    },
  };
}
