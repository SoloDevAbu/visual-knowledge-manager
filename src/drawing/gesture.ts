import type { Advanced } from "../canvas/advanced";
import type { Point, Shape } from "../canvas/geometry";
import { newId } from "../data/storage";
import {
  append,
  freehand,
  sample,
  paintVector,
  stroke,
  type Kind,
  type Vector,
  type Sample,
} from "./vector";

export type Tool = Kind | "select" | "hand" | "erase";
export const names: Record<Tool, string> = {
  pen: "Pen",
  pencil: "Pencil",
  highlighter: "Highlighter",
  rect: "Rectangle",
  round: "Rounded rectangle",
  ellipse: "Ellipse",
  circle: "Circle",
  triangle: "Triangle",
  diamond: "Diamond",
  line: "Line",
  arrow: "Arrow",
  sticky: "Sticky note",
  select: "Select",
  hand: "Hand",
  erase: "Stroke eraser",
};

export function dragBox(start: Point, end: Point, v: Vector, zoom: number) {
  const dx = end.x - start.x,
    dy = end.y - start.y;
  const line = v.kind === "line" || v.kind === "arrow";
  if (Math.hypot(dx, dy) * zoom < 3) {
    const width = line ? 180 : v.kind === "sticky" ? 192 : 168,
      height = line
        ? 26
        : v.kind === "circle" || v.kind === "sticky"
          ? width
          : 110;
    return {
      box: { x: start.x - width / 2, y: start.y - height / 2, width, height },
      vector: v,
    };
  }
  if (line) {
    const angle =
      (Math.round((Math.atan2(dy, dx) * 180) / Math.PI) + 360) % 360;
    const pad = Math.max(10, v.width + 6);
    return {
      box: {
        x: Math.min(start.x, end.x) - pad,
        y: Math.min(start.y, end.y) - pad,
        width: Math.abs(dx) + pad * 2,
        height: Math.abs(dy) + pad * 2,
      },
      vector: { ...v, angle },
    };
  }
  let width = Math.max(2, Math.abs(dx)),
    height = Math.max(2, Math.abs(dy));
  if (v.kind === "circle") width = height = Math.max(width, height);
  return {
    box: {
      x: start.x - (dx < 0 ? width : 0),
      y: start.y - (dy < 0 ? height : 0),
      width,
      height,
    },
    vector: v,
  };
}
type Gesture = {
  id: number;
  start: Sample;
  end: Sample;
  samples: Sample[];
  vector: Vector;
  erase?: Map<string, Shape>;
  warned?: boolean;
  trail: Sample[];
  drawn?: Sample;
};
export function gestures(
  port: Advanced,
  tool: () => Tool,
  style: () => Vector,
  finish: (kind: Kind) => void,
  notice: (e: unknown) => void,
) {
  const { surface, signal } = port;
  const opt = { capture: true, signal };
  const canvas = document.createElement("canvas");
  canvas.className = "ink draw-preview";
  const ctx = canvas.getContext("2d")!;
  let active: Gesture | undefined,
    raf = 0,
    saving = false;

  function stop() {
    if (active && surface.hasPointerCapture(active.id))
      surface.releasePointerCapture(active.id);
    active = undefined;
    cancelAnimationFrame(raf);
    raf = 0;
    if (canvas.isConnected) {
      canvas.remove();
      canvas.width = 1;
      canvas.height = 1;
    }
  }
  function preview() {
    raf = 0;
    const g = active;
    if (!g) return;
    const { c, size, dark } = port.state(),
      z = c.zoom,
      v = g.vector;
    const d = canvas.width / size.width;
    ctx.setTransform(
      z * d,
      0,
      0,
      z * d,
      (size.width / 2 - c.x * z) * d,
      (size.height / 2 - c.y * z) * d,
    );
    if (g.erase) {
      ctx.lineWidth = 2 / z;
      ctx.strokeStyle = "#d35355";
      for (const p of g.erase.values())
        ctx.strokeRect(p.x, p.y, p.width, p.height);
    } else if (!freehand(v.kind)) {
      ctx.clearRect(
        c.x - size.width / 2 / z,
        c.y - size.height / 2 / z,
        size.width / z,
        size.height / z,
      );
      const { box, vector } = dragBox(g.start, g.end, v, z);
      paintVector(ctx, vector, box, "", dark);
    } else {
      // Paint only new segments between frames. One composited canvas gives
      // translucent ink consistent opacity, including on self-intersections.
      ctx.lineCap = "round";
      ctx.strokeStyle = v.color;
      for (const p of g.trail) {
        const from = g.drawn ?? p;
        ctx.beginPath();
        ctx.lineWidth =
          v.width * (v.kind === "highlighter" ? 1 : 0.32 + 1.36 * p.pressure);
        ctx.moveTo(from.x, from.y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        g.drawn = p;
      }
      g.trail.length = 0;
    }
  }
  function point(g: Gesture, e: PointerEvent) {
    const p = sample(e, port.position(e));
    const z = port.state().c.zoom;
    if (g.erase) {
      const { size, c } = port.state();
      const dx = p.x - g.end.x,
        dy = p.y - g.end.y,
        n = Math.min(96, Math.max(1, Math.ceil((Math.hypot(dx, dy) * z) / 4)));
      for (let i = 1; i <= n; i++) {
        const t = port.hit({
          x: (g.end.x + (dx * i) / n - c.x) * z + size.width / 2,
          y: (g.end.y + (dy * i) / n - c.y) * z + size.height / 2,
        });
        if (!t?.vector || !freehand(t.vector.kind)) continue;
        if (t.cluster || t.org?.locked) {
          if (!g.warned)
            notice(Error("Unlock or ungroup strokes before erasing."));
          g.warned = true;
          continue;
        }
        g.erase.set(t.id, t);
      }
    } else if (freehand(g.vector.kind)) {
      append(g.samples, p, 0.32 / z);
      g.trail.push(p);
    }
    g.end = p;
    raf ||= requestAnimationFrame(preview);
  }
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (
        e.target !== surface ||
        e.button !== 0 ||
        surface.dataset.space ||
        e.ctrlKey ||
        e.metaKey ||
        tool() === "select" ||
        tool() === "hand"
      )
        return;
      if (!port.ready()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (active || saving) {
        notice(Error("Wait for the current stroke to save."));
        return;
      }
      surface.focus({ preventScroll: true });
      const start = sample(e, port.position(e)),
        vector = style();
      active = {
        id: e.pointerId,
        start,
        end: start,
        vector,
        samples: [],
        trail: [],
        erase: tool() === "erase" ? new Map() : undefined,
      };
      surface.setPointerCapture(e.pointerId);
      const { size } = port.state(),
        d = Math.min(
          devicePixelRatio,
          4096 / Math.max(size.width, size.height),
        );
      canvas.width = Math.ceil(size.width * d);
      canvas.height = Math.ceil(size.height * d);
      canvas.style.opacity = String(
        !active.erase && freehand(vector.kind) ? vector.opacity / 100 : 1,
      );
      surface.append(canvas);
      notice("");
      point(active, e);
    },
    opt,
  );
  window.addEventListener(
    "pointermove",
    (e) => {
      if (!active || active.id !== e.pointerId) return;
      e.stopImmediatePropagation();
      const samples = e.getCoalescedEvents?.();
      if (samples?.length) {
        for (const s of samples) point(active, s);
      } else point(active, e);
    },
    opt,
  );
  async function commit(g: Gesture) {
    if (g.erase) {
      if (g.erase.size)
        await port.commit({ before: [...g.erase.values()], after: [] });
      return;
    }
    const v = g.vector;
    const output = freehand(v.kind)
      ? stroke(g.samples, v.width)
      : dragBox(g.start, g.end, v, port.state().c.zoom);
    const vector =
      "points" in output ? { ...v, points: output.points } : output.vector;
    const z = await port.top(1);
    if (signal.aborted) return;
    if (!port.ready()) throw Error("Canvas changed. Draw again.");
    await port.commit({
      before: [],
      after: [
        {
          ...output.box,
          id: newId(),
          item: newId(),
          z,
          style: 1,
          color: 0,
          revision: 0,
          vector,
          card: { title: names[v.kind], revision: 0, text: "" },
        },
      ],
    });
    if (!signal.aborted) finish(v.kind);
  }
  window.addEventListener(
    "pointerup",
    (e) => {
      const g = active;
      if (!g || g.id !== e.pointerId) return;
      e.stopImmediatePropagation();
      const end = port.position(e);
      if (end.x !== g.end.x || end.y !== g.end.y) point(g, e);
      preview();
      active = undefined;
      saving = true;
      void commit(g)
        .catch(notice)
        .finally(() => {
          saving = false;
          stop();
        });
    },
    opt,
  );
  window.addEventListener(
    "keydown",
    (e) => {
      if (!active) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape") stop();
    },
    opt,
  );
  surface.addEventListener(
    "wheel",
    (e) => {
      if (active) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    { ...opt, passive: false },
  );
  for (const kind of ["pointercancel", "lostpointercapture"] as const)
    surface.addEventListener(
      kind,
      (e) => {
        if (e.pointerId === active?.id) stop();
      },
      opt,
    );
  surface.addEventListener(
    "dblclick",
    (e) => {
      if (tool() !== "select") e.stopImmediatePropagation();
    },
    opt,
  );
  window.addEventListener(
    "blur",
    () => {
      if (active) stop();
    },
    opt,
  );
  signal.addEventListener("abort", stop, { once: true });
  return stop;
}
