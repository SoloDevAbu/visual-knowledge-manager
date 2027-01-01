import { useTheme } from "../state/theme";
import type { BoardPort } from "../assets/bridge";
import {
  bounds,
  handles,
  screen,
  viewport,
  contains,
  type Point,
  type Shape,
  type Rect,
} from "../canvas/geometry";
import type { View } from "../canvas/overlay";
import { graph, type Pair, type Wire } from "../native/graph";
import { newId, storageMessage } from "../data/storage";
import { route, tip, tones } from "./paths";
import "./connections.css";
export type Hooks = {
  state: () => View;
  hit: (point: Point) => Shape | undefined;
  clear: () => void;
  paint?: (selected: Shape[], preview?: Shape[]) => void;
};
function operation(
  w: string,
  board: string,
  id: string,
  revision: number,
  before: Pair | null,
  after: Pair | null,
) {
  return {
    key: id,
    revision,
    run: (undo: boolean, revision: number) =>
      graph(w)("wire", { board, id, revision, value: undo ? before : after }),
  };
}
export function pair(row: Wire): Pair {
  return { a: row.a.id, b: row.b.id, style: row.style };
}
export function initial(a: string, b: string): Pair {
  return {
    a,
    b,
    style: {
      color: useTheme.getState().prefs.layout.appearance?.wire ?? 0,
      width: 2,
      dash: 0,
      both: false,
      route: useTheme.getState().prefs.layout.appearance?.route ?? 0,
      label: "",
    },
  };
}
export function install(port: BoardPort, h: Hooks) {
  const { surface, signal, schedule, data } = port,
    { workspace: w, board } = data.target,
    host = surface.parentElement!;
  const canvas = document.createElement("canvas");
  canvas.className = "ink";
  canvas.hidden = true;
  surface.prepend(canvas);
  const ctx = canvas.getContext("2d")!;
  // Cache the stationary layer only during dense transforms. Keep it behind
  // the moving paths, releasing the extra backing store on pointer up.
  const still = document.createElement("canvas");
  still.className = "ink";
  let cached = "",
    painted = "",
    moving: Wire[] = [];

  const handle = document.createElement("button"),
    menu = document.createElement("button"),
    status = document.createElement("span");
  handle.className = "wire-dot";
  handle.textContent = "→";
  handle.title = "Drag to connect or click for options";
  handle.ariaLabel = "Connect card";
  handle.hidden = true;
  menu.className = "wire-menu";
  menu.textContent = "→  Connections";
  status.className = "wire-msg";
  status.role = "status";
  host.append(handle, menu, status);
  const opt = { signal, capture: true };
  canvas.addEventListener(
    "contextrestored",
    () => {
      painted = "";
      schedule();
    },
    { signal },
  );
  let wires: Wire[] = [],
    selected: Shape[] = [],
    area: Rect | undefined,
    version = "",
    generation = 0,
    timer = 0;
  let paths: { wire: Wire; path: Path2D }[] = [],
    active: Wire | undefined,
    drag: { from: Shape; end: Point; id: number; moved: boolean } | undefined;
  function notice(e: unknown) {
    status.textContent =
      typeof e === "string" && e.includes(" ") ? e : storageMessage(e);
  }
  function load(r: Rect) {
    area = r;
    const token = ++generation;
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
      try {
        const next: Wire[] = [];
        let after = 0;
        while (token === generation) {
          const rows = await graph(w)("wires", { board, bounds: r, after });
          if (token !== generation || !Array.isArray(rows)) return;
          next.push(...rows);
          if (rows.length < 100) break;
          if (next.length >= 2000) {
            notice("Dense connections · zoom in");
            break;
          }
          after = rows.at(-1)!.seq;
        }
        cached = painted = "";
        wires = next;
        canvas.dataset.wires = String(next.length);
        schedule();
      } catch (e) {
        if (token === generation && e === "busy") {
          area = undefined;
          schedule();
        } else if (token === generation && typeof e === "string") notice(e);
      }
    }, 60);
  }
  async function save(value: Pair | null, old?: Wire) {
    if (!port.ready()) throw "busy";
    const effect = operation(
      w,
      board,
      old?.id ?? newId(),
      old?.revision ?? 0,
      old ? pair(old) : null,
      value,
    );
    await port.commit({ before: [], after: [], effect });
    active = undefined;
    status.textContent = "";
    schedule();
  }
  async function manage(row?: Wire) {
    if (!port.ready()) return;
    const module = await import("./WireDialog");
    if (!signal.aborted && port.ready())
      module.manage(port, selected, wires, row, save);
  }
  menu.onclick = () => void manage(active);
  handle.onclick = (e) => {
    if (!e.detail) void manage();
  };
  handle.onpointerdown = (e) => {
    if (!selected[0] || !port.ready() || e.button) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    drag = {
      from: selected[0],
      end: port.position(e),
      id: e.pointerId,
      moved: false,
    };
  };
  handle.onpointermove = (e) => {
    if (!drag) return;
    drag.end = port.position(e);
    drag.moved = true;
    schedule();
  };
  handle.onlostpointercapture = () => {
    drag = undefined;
    schedule();
  };
  handle.onpointerup = (e) => {
    if (!drag) return;
    const { from, moved } = drag;
    drag = undefined;
    schedule();
    const box = surface.getBoundingClientRect(),
      to = h.hit({ x: e.x - box.x, y: e.y - box.y });
    if (!moved) void manage();
    else if (to && from.item !== to.item)
      void save(initial(from.id, to.id)).catch(notice);
    else notice("Choose a different card");
  };
  surface.addEventListener(
    "pointerdown",
    (e) => {
      if (
        !port.ready() ||
        e.button ||
        surface.dataset.hand === "true" ||
        surface.dataset.space === "true"
      )
        return;
      const box = surface.getBoundingClientRect(),
        pt = { x: e.x - box.x, y: e.y - box.y };
      status.textContent = "";
      active = undefined;
      if (!h.hit(pt)) {
        for (let i = paths.length - 1; i >= 0; i--) {
          const p = paths[i]!;
          if (ctx.isPointInStroke(p.path, pt.x, pt.y)) {
            active = p.wire;
            break;
          }
        }
      }
      menu.textContent = active ? "Edit connection" : "→  Connections";
      schedule();
      if (!active) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      h.clear();
      surface.focus();
    },
    opt,
  );
  surface.addEventListener(
    "dblclick",
    (e) => {
      if (active) {
        e.stopImmediatePropagation();
        void manage(active);
      }
    },
    opt,
  );
  window.addEventListener(
    "keydown",
    (e) => {
      if (
        !port.ready() ||
        document.querySelector("dialog[open]") ||
        !(e.target === surface || e.target === handle || drag)
      )
        return;
      if (e.key === "Escape" && (drag || active)) {
        drag = active = undefined;
        menu.textContent = "→  Connections";
        schedule();
      } else if (active && (e.key === "Delete" || e.key === "Backspace"))
        void save(null, active).catch(notice);
      else if (
        (active && e.key === "Enter") ||
        (e.key.toLowerCase() === "l" && !e.ctrlKey && !e.metaKey && !e.altKey)
      )
        void manage(active);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    opt,
  );
  h.paint = (rows, preview) => {
    if (selected !== rows) cached = "";
    selected = rows;
    const { c, size, dark } = h.state(),
      project = (p: Point) => screen(c, size, p);
    const edited = surface.dataset.edits ?? "";
    if (edited !== version) {
      version = edited;
      area = undefined;
      active = undefined;
      menu.textContent = "→  Connections";
    }
    if (!area || !contains(area, viewport(c, size)))
      load(viewport(c, size, 220));
    const first = rows[0];
    handle.hidden =
      rows.length !== 1 ||
      !!preview ||
      !first ||
      !!host.querySelector(".ProseMirror");
    if (!handle.hidden && first) {
      const [x, y] = handles(bounds(rows)).e;
      const p = project({ x: x!, y: y! });
      handle.style.left = p.x + 10 + "px";
      handle.style.top = p.y - 11 + "px";
    }
    const split = preview && wires.length >= 100;
    if (!split && still.isConnected) {
      still.remove();
      still.width = 1;
      cached = "";
      moving = [];
    }
    if (!wires.length && !drag) {
      if (!canvas.hidden) {
        canvas.hidden = true;
        canvas.width = 1;
      }
      paths = [];
      return;
    }
    canvas.hidden = false;
    const d = Math.min(
      devicePixelRatio,
      4096 / Math.max(size.width, size.height),
    );
    const width = Math.ceil(size.width * d),
      height = Math.ceil(size.height * d);
    // Selection and text updates redraw the overlay without moving any wires.
    // Keep the corresponding hit paths until the layer actually changes.
    const key = [
      c.x,
      c.y,
      c.zoom,
      d,
      size.width,
      size.height,
      dark,
      active?.id,
    ].join();
    if (painted === key && !preview && !drag) return;
    painted = preview || drag ? "" : key;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, size.width, size.height);
    const local = new Map((preview ?? []).map((p) => [p.id, p]));
    paths = [];
    if (split) {
      if (cached !== key) {
        cached = key;
        canvas.before(still);
        still.width = width;
        still.height = height;
        const layer = still.getContext("2d")!;
        layer.scale(d, d);
        moving = [];
        for (const wire of wires) {
          if (local.has(wire.a.id) || local.has(wire.b.id)) moving.push(wire);
          else paint(layer, wire);
        }
      }
    }
    for (const wire of split ? moving : wires) paint(ctx, wire);
    function paint(ctx: CanvasRenderingContext2D, wire: Wire) {
      const { a, b, style: s } = wire;
      const points = route(
        local.get(a.id) ?? a,
        local.get(b.id) ?? b,
        s.route,
      ).map(project);
      const start = points[0]!,
        end = points.at(-1)!,
        path = new Path2D();
      path.moveTo(start.x, start.y);
      if (points.length === 3)
        path.quadraticCurveTo(points[1]!.x, points[1]!.y, end.x, end.y);
      else
        for (let i = 1; i < points.length; i++)
          path.lineTo(points[i]!.x, points[i]!.y);
      if (!split) paths.push({ wire, path });
      ctx.strokeStyle = ctx.fillStyle = tones[s.color]!;
      ctx.lineWidth = active?.id === wire.id ? s.width + 3 : s.width;
      ctx.setLineDash(s.dash === 1 ? [8, 5] : s.dash === 2 ? [2, 4] : []);
      ctx.stroke(path);
      if (c.zoom > 0.16 || active?.id === wire.id) {
        tip(ctx, points.at(-2)!, end, 8 + s.width);
        if (s.both) tip(ctx, points[1]!, start, 8 + s.width);
        if (s.label && c.zoom > 0.42) {
          const x =
            (start.x + end.x + (s.route === 1 ? 2 * points[1]!.x : 0)) /
            (s.route === 1 ? 4 : 2);
          const y =
            (start.y + end.y + (s.route === 1 ? 2 * points[1]!.y : 0)) /
            (s.route === 1 ? 4 : 2);
          ctx.textAlign = "center";
          ctx.font = "600 12px system-ui";
          ctx.setLineDash([]);
          ctx.lineWidth = 5;
          ctx.strokeStyle = dark ? "#182322" : "#fff";
          ctx.strokeText(s.label, x, y + 4, 200);
          ctx.fillText(s.label, x, y + 4, 200);
        }
      }
    }
    if (drag) {
      const p = project({
          x: drag.from.x + drag.from.width / 2,
          y: drag.from.y + drag.from.height / 2,
        }),
        q = project(drag.end);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#198673";
      ctx.setLineDash([5, 4]);
      ctx.stroke();
    }
    ctx.resetTransform();
    ctx.lineWidth = 14;
    ctx.setLineDash([]);
  };
  signal.addEventListener(
    "abort",
    () => {
      generation++;
      clearTimeout(timer);
      canvas.width = 1;
      still.width = 1;
      for (const el of [still, canvas, handle, menu, status]) el.remove();
      delete h.paint;
    },
    { once: true },
  );
  schedule();
}
