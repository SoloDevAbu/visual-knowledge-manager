import { editable } from "./mixed";
import { attachAdvanced } from "./advanced";
import { library, canvasShortcut, markCopy } from "../bookmarks/bridge";
import { bindFiles, launch, spaceKey } from "../assets/bridge";
import { connect } from "../app/leave";
import { newId, storageMessage } from "../data/storage";
import { order, capacity, type WindowLoader } from "./scene";
import {
  world,
  type Point,
  type Rect,
  type Shape,
  type Card,
} from "./geometry";
import { Tools, type Draft } from "./Tools";
import {
  textLayout,
  cards,
  layer as overlay,
  rect,
  outline,
  type View,
} from "./overlay";
import {
  collect,
  expand,
  layer,
  edge,
  copy,
  remember,
  currentClip,
  copies,
  tooMany,
  type Data,
} from "./commands";
import {
  translate,
  bounds,
  resize,
  handles,
  snap,
  arrange,
  type Guides,
} from "./transforms";
import { invalidateHistory, historyFor, type Command } from "./history";

type Host = {
  noteColor?: number;
  surface: HTMLElement;
  data: Data;
  view: WindowLoader;
  signal: AbortSignal;
  ui: (node: React.ReactNode) => void;
  schedule: () => void;
  fail: (e: unknown) => void;
  state: () => View;
  pan: (dx: number, dy: number) => void;
  move: (c: View["c"]) => void;
  centerNote: (p: Shape) => void;
  panning: () => boolean;
};
type Gesture = {
  id: number;
  down: Point;
  start: Point;
  cursor: Point;
  mode: "move" | "resize" | "marquee";
  handle: string;
  shift: boolean;
  alt: boolean;
  active: boolean;
  released?: boolean;
  before: Shape[];
  single?: Shape;
  ready: Promise<void>;
};
export function attach({
  noteColor = 4,
  surface,
  data,
  view,
  signal,
  ui,
  schedule,
  state,
  pan,
  panning,
  move,
  centerNote,
  fail,
}: Host) {
  const history = historyFor(data.target.board);
  const labels = overlay(surface),
    feedback = overlay(surface, true),
    layout = textLayout();
  const alive = () => !signal.aborted;
  const workspace = data.target.workspace;
  const options = { signal };
  let selectionBounds: Rect;
  let selected: Shape[] = [],
    ids = new Set<string>(),
    draft: Draft | undefined,
    menu: Point | undefined,
    notice = "";
  let gesture: Gesture | undefined,
    space = false,
    grid = false,
    busy = false;
  let marquee: Rect | undefined,
    guides: Guides = {},
    preview: Shape[] | undefined;
  let raf = 0,
    serial = 0;
  let focusFrame = 0;
  function focus() {
    if (!alive()) return;
    if (surface.parentElement?.querySelector("dialog[open]")) {
      cancelAnimationFrame(focusFrame);
      focusFrame = requestAnimationFrame(() => {
        if (alive() && !draft && !menu) surface.focus({ preventScroll: true });
      });
    } else surface.focus({ preventScroll: true });
  }
  function update() {
    if (!alive()) return;
    port?.onTools?.();
    const first = selected[0];
    surface.dataset.selected = String(selected.length);
    surface.dataset.busy = String(busy);
    ui(
      <Tools
        count={selected.length}
        grouped={selected.some((p) => p.cluster)}
        editable={editable(first) && selected.length === 1}
        color={
          first?.vector || first?.org?.kind
            ? -1
            : selected.every((p) => p.color === first?.color)
              ? first?.color
              : undefined
        }
        undo={!!history.past.length}
        redo={!!history.future.length}
        dark={state().dark}
        grid={grid}
        busy={busy}
        run={run}
        draft={draft}
        menu={menu}
        notice={notice}
      />,
    );
  }
  function select(rows: Shape[]) {
    if (rows.length > capacity) throw new Error(tooMany);
    selected = rows.sort(order);
    selectionBounds = bounds(rows);
    ids = new Set(rows.map((p) => p.id));
    redraw();
    update();
  }
  function screenPoint(e: Point) {
    const box = surface.getBoundingClientRect();
    return { x: e.x - box.left, y: e.y - box.top };
  }
  function at(p: Point) {
    const { c, size } = state();
    return world(c, size, p);
  }
  function hit(p: Point) {
    const w = at(p);
    return view.scene.hit(w.x, w.y);
  }
  function handle(p: Point) {
    if (selected.length)
      for (const [key, [x, y]] of Object.entries(
        handles(rect(selectionBounds, state())),
      )) {
        if (Math.abs(p.x - x!) <= 6 && Math.abs(p.y - y!) <= 6) return key;
      }
    return "";
  }
  function error(e: unknown) {
    if (!alive()) {
      if (!(e instanceof Error)) fail(e);
      return;
    }
    notice = e instanceof Error ? e.message : storageMessage(e);
    if (notice === tooMany) select([]);
    if (e === "conflict") {
      invalidateHistory(data.target.board);
      fail(e);
    }
    update();
  }
  function redraw() {
    if (!raf && alive()) raf = requestAnimationFrame(draw);
  }
  function draw() {
    raf = 0;
    const v = state(),
      g = gesture;
    if (g?.active && !g.released) {
      const speed = (x: number, max: number) =>
        Math.min(16, Math.max(0, 30 - x)) -
        Math.min(16, Math.max(0, 30 + x - max));
      const dx = speed(g.cursor.x, v.size.width),
        dy = speed(g.cursor.y, v.size.height);
      if (dx || dy) {
        pan(dx, dy);
        redraw();
      }
      compute(g);
    }
    port?.onPaint?.();
    links.paint?.(selected, preview);
    const extent = marquee ?? (preview ? bounds(preview) : selectionBounds);
    const ctx = feedback.begin(
      v.size,
      !!(selected.length || marquee || preview),
      extent && guides.x === undefined && guides.y === undefined
        ? rect(extent, v)
        : undefined,
    );
    if (ctx) {
      if (preview) cards(layout, ctx, preview, v, true);
      outline(ctx, v, preview ?? selected, marquee, guides, extent);
    }
  }
  function compute(g: Gesture) {
    const w = at(g.cursor);
    if (g.mode === "marquee") {
      marquee = {
        left: Math.min(g.start.x, w.x),
        right: Math.max(g.start.x, w.x),
        top: Math.min(g.start.y, w.y),
        bottom: Math.max(g.start.y, w.y),
      };
      return;
    }
    if (!selected.length) return;
    const r = selectionBounds,
      delta = { x: w.x - g.start.x, y: w.y - g.start.y };
    const { c } = state(),
      margin = 64 / c.zoom;
    const near = g.alt
      ? []
      : view.scene.nearby(
          {
            left: r.left + Math.min(0, delta.x) - margin,
            right: r.right + Math.max(0, delta.x) + margin,
            top: r.top + Math.min(0, delta.y) - margin,
            bottom: r.bottom + Math.max(0, delta.y) + margin,
          },
          ids,
        );
    const adj = snap(r, delta, g.handle, near, c.zoom, grid && !g.alt);
    guides = adj.guides;
    preview =
      g.mode === "resize"
        ? resize(selected, r, g.handle, adj.x, adj.y, g.shift)
        : translate(selected, adj.x, adj.y, preview);
  }
  function reset() {
    const g = gesture;
    gesture = undefined;
    marquee = undefined;
    guides = {};
    preview = undefined;
    if (g && surface.hasPointerCapture(g.id))
      surface.releasePointerCapture(g.id);
    surface.style.cursor = "";
    if (g?.active) schedule();
    redraw();
  }
  function cancel() {
    serial++;
    const g = gesture;
    reset();
    if (g) select(g.before);
    menu = undefined;
    draft = undefined;
    notice = "";
    update();
    focus();
  }
  async function apply(command: Command | "undo" | "redo") {
    if (!alive()) return;
    const t = performance.now();
    const result = await history.apply(command, data.submit);
    if (!result || !alive()) return;
    surface.dataset.commit = String(performance.now() - t);
    surface.dataset.edits = String(Number(surface.dataset.edits ?? 0) + 1);
    const { ids: changed, next, selection } = result;
    if (result.content && next[0]) view.scene.refreshCard(next[0]);
    view.patch(changed, next);
    if (typeof command === "object" && command.session) {
      const row = next[0]!;
      select(
        row.cluster
          ? selected.map((p) => (p.id === row.id ? row : p))
          : next.slice(),
      );
      return next[0];
    }
    const keep = selection && new Set(selection);
    const refreshed = keep ? next.filter((p) => keep.has(p.id)) : next.slice();
    if (refreshed.length === 1 && refreshed[0]?.cluster) {
      select([]);
      const group = await expand(data, alive, refreshed);
      if (alive()) select(group);
    } else select(refreshed);
    draft = undefined;
  }
  async function execute(task: () => Promise<unknown>) {
    if (busy || !alive()) return;
    busy = true;
    notice = "";
    update();
    try {
      await task();
    } catch (e) {
      error(e);
    } finally {
      busy = false;
      update();
    }
  }
  function visited(p: Shape) {
    window.dispatchEvent(new CustomEvent("vkm-visited", { detail: p }));
  }
  function open(at: Point, style: number, shape?: Shape) {
    if (shape && !editable(shape)) return;
    if (shape) visited(shape);
    if (shape?.card?.bookmark) {
      update();
      requestAnimationFrame(() => library({ id: shape.item }));
      return;
    }
    if (shape?.card?.file) return launch("card", shape);
    let session = Symbol();
    const d: Draft = {
      at,
      style,
      shape,
      view: state,
      data,
      close: cancel,
      track: (fn) => {
        d.position = fn;
      },
      loaded: (p) => {
        d.shape = p;
      },
      async save(card, independent = false) {
        if (!alive() || draft !== d) throw "cancelled";
        const prev = independent ? undefined : d.shape;
        const token = independent ? Symbol() : session;
        const row = prev
          ? { ...prev, card: { ...card, revision: prev.card!.revision } }
          : {
              id: newId(),
              item: newId(),
              revision: 0,
              x: at.x - 120,
              y: at.y - 78,
              width: 240,
              height: 156,
              z: await edge(data, 1),
              style,
              color: noteColor,
              card: { ...card, revision: 0 },
            };
        const saved = await apply({
          before: prev ? [prev] : [],
          after: [row],
          content: !!prev,
          session: token,
        });
        if (!saved) throw "cancelled";
        session = token;
        d.shape = {
          ...saved,
          card: { ...saved.card!, document: card.document },
        };
      },
    };
    draft = d;
    update();
  }
  function run(name: string, card?: Card) {
    if (busy || gesture || (panning() && name !== "cancel")) return;
    const point = menu && at(screenPoint(menu));
    menu = undefined;
    notice = "";
    if (name === "cancel") {
      cancel();
      return;
    }
    if (name === "bookmark") {
      update();
      requestAnimationFrame(() => library({ point: point ?? state().c }));
      return;
    }
    if (name === "files") return launch("pick");
    if (name === "more") {
      const box = surface.getBoundingClientRect();
      menu = { x: box.left + box.width / 2 + 60, y: box.bottom - 110 };
      update();
      return;
    }
    if (!draft) focus();
    const { c } = state();
    const center = point ?? { x: c.x, y: c.y };
    const first = selected[0];
    if (name === "text" || name === "note" || name === "edit") {
      if (name === "edit" && (!first?.card || selected.length !== 1)) return;
      open(
        center,
        name === "edit" ? first!.style! : name === "note" ? 2 : 1,
        name === "edit" ? first : undefined,
      );
      return;
    }
    const ticket = ++serial;
    const live = () => alive() && ticket === serial;
    void execute(async () => {
      if (name === "save" && draft && card) {
        const { at, shape, style } = draft;
        if (shape)
          await apply({
            before: [shape],
            after: [{ ...shape, card }],
            content: true,
          });
        else {
          const z = await edge(data, 1);
          const width = 240,
            height = style === 2 ? 156 : 96;
          await apply({
            before: [],
            after: [
              {
                id: newId(),
                item: newId(),
                revision: 0,
                x: at.x - width / 2,
                y: at.y - height / 2,
                width,
                height,
                z,
                style,
                card,
                color: style === 2 ? noteColor : 0,
              },
            ],
          });
        }
        focus();
        return;
      }
      if (name === "snap") {
        grid = !grid;
        return;
      }
      if (name === "clear") {
        select([]);
        return;
      }
      if (name === "dismiss") return;
      if (name === "undo" || name === "redo") {
        await apply(name);
        return;
      }
      if (name === "all") {
        const batch = await collect(data, live);
        if (live()) select(batch);
        return;
      }
      if (name === "paste" || name === "duplicate") {
        const clip =
          name === "paste"
            ? currentClip(workspace)
            : copy(workspace, await data.hydrate(selected));
        const z = await edge(data, clip.rows.length);
        if (live())
          await apply({
            before: [],
            after: copies(clip, z, name === "paste" ? center : undefined),
          });
        clip.count++;
        return;
      }
      if (!first) return;
      const before = selected;
      if (name === "copy" || name === "cut") {
        const clip = copy(workspace, await data.hydrate(before));
        if (!live()) return;
        remember(clip);
        markCopy();
      }
      if (name === "copy") return;
      if (name === "delete" || name === "cut") {
        await apply({ before, after: [] });
        return;
      }
      if (["front", "back", "forward", "backward"].includes(name)) {
        const cmd = await layer(data, before, name, live);
        if (live()) await apply(cmd);
        return;
      }
      let after: Shape[];
      if (name === "group" || name === "ungroup") {
        if (name === "group" && before.length < 2) return;
        const cluster = name === "group" ? newId() : null;
        after = before.map((p) => ({ ...p, cluster }));
      } else if (name.startsWith("color"))
        after = before.map((p) => ({ ...p, color: Number(name.slice(5)) }));
      else after = arrange(before, name);
      await apply({ before, after });
    });
  }
  function selectHit(p: Shape, shift: boolean, live: () => boolean) {
    const toggle = (rows: Shape[]) => {
      if (!live()) return;
      if (!rows.some((q) => q.id === p.id && q.revision === p.revision))
        throw "conflict";
      preview = undefined;
      if (gesture?.active) schedule();
      if (!shift) select(rows);
      else if (ids.has(p.id)) {
        const removing = new Set(rows.map((q) => q.id));
        select(selected.filter((q) => !removing.has(q.id)));
      } else select([...selected, ...rows.filter((q) => !ids.has(q.id))]);
    };
    if (!p.cluster) {
      toggle([p]);
      return Promise.resolve();
    }
    return collect(data, live, undefined, p.cluster).then(toggle);
  }
  surface.addEventListener(
    "pointerdown",
    (e) => {
      if (surface.dataset.hand === "true") return;
      if (draft && e.button === 1) return;
      if (gesture || busy || panning() || menu || draft) {
        e.stopImmediatePropagation();
        return;
      }
      if (e.button !== 0 || space || e.ctrlKey || e.metaKey) {
        surface.style.cursor = "";
        return;
      }
      e.stopImmediatePropagation();
      e.preventDefault();
      focus();
      const pos = screenPoint(e),
        key = handle(pos),
        p = hit(pos);
      const g: Gesture = {
        id: e.pointerId,
        down: pos,
        start: at(pos),
        cursor: pos,
        handle: key,
        mode: key ? "resize" : p ? "move" : "marquee",
        shift: e.shiftKey,
        alt: e.altKey,
        active: false,
        before: selected,
        single:
          !key && !e.shiftKey && p && ids.has(p.id) && selected.length > 1
            ? p
            : undefined,
        ready: Promise.resolve(),
      };
      gesture = g;
      surface.setPointerCapture(g.id);
      notice = "";
      if (!key && p && (e.shiftKey || !ids.has(p.id))) {
        try {
          g.ready = selectHit(p, e.shiftKey, () => gesture === g).catch((e) => {
            if (gesture === g && alive()) {
              cancel();
              error(e);
            }
          });
        } catch (e) {
          cancel();
          error(e);
        }
      } else if (!key && !p && !e.shiftKey) select([]);
    },
    options,
  );
  surface.addEventListener(
    "pointermove",
    (e) => {
      const g = gesture;
      if (!g) {
        if (!panning() && !space) {
          const pos = screenPoint(e),
            key = handle(pos);
          surface.style.cursor = key ? key + "-resize" : hit(pos) ? "move" : "";
        }
        return;
      }
      if (g.id !== e.pointerId || g.released) return;
      g.cursor = screenPoint(e);
      g.alt = e.altKey;
      g.shift = e.shiftKey;
      if (
        !g.active &&
        Math.hypot(g.cursor.x - g.down.x, g.cursor.y - g.down.y) > 3
      ) {
        g.active = true;
        schedule();
      }
      if (g.active) redraw();
    },
    options,
  );
  surface.addEventListener(
    "pointerup",
    (e) => {
      const g = gesture;
      if (!g || g.id !== e.pointerId) return;
      g.cursor = screenPoint(e);
      g.released = true;
      const ticket = ++serial;
      const live = () => alive() && serial === ticket;
      void execute(async () => {
        await g.ready;
        if (gesture !== g || !live()) return;
        if (g.active) compute(g);
        const area = marquee,
          after = preview;
        if (after) {
          // Keep the local preview until the writer acknowledges or rejects it.
          try {
            await apply({ before: selected, after });
          } finally {
            reset();
          }
          return;
        }
        reset();
        if (!g.active && g.single) {
          const p = g.single;
          select(
            p.cluster ? selected.filter((q) => q.cluster === p.cluster) : [p],
          );
        }
        if (area && area.left < area.right && area.top < area.bottom) {
          const hits = await collect(data, live, area);
          const all = await expand(data, live, hits);
          if (live())
            select(
              g.shift
                ? [...selected, ...all.filter((p) => !ids.has(p.id))]
                : all,
            );
        }
      });
    },
    options,
  );
  surface.addEventListener(
    "lostpointercapture",
    (e) => {
      if (gesture?.id === e.pointerId && !gesture.released) cancel();
    },
    options,
  );
  surface.addEventListener(
    "pointercancel",
    () => {
      if (gesture && !history.busy) cancel();
    },
    options,
  );
  surface.addEventListener(
    "dblclick",
    (e) => {
      if (busy || gesture || draft) return;
      const pos = screenPoint(e),
        p = hit(pos);
      if (space || (p && !p.card)) return;
      if (p?.card?.file) return launch("preview", p);
      if (!draft) open(at(pos), p?.style ?? 2, p);
    },
    options,
  );
  surface.addEventListener(
    "contextmenu",
    (e) => {
      e.preventDefault();
      if (busy || gesture || draft) return;
      const p = hit(screenPoint(e)),
        ticket = ++serial;
      void execute(async () => {
        if (p && !ids.has(p.id))
          await selectHit(p, false, () => alive() && serial === ticket);
        if (!p) select([]);
        if (ticket === serial) menu = { x: e.clientX, y: e.clientY };
      });
    },
    options,
  );
  for (const name of ["wheel", "gesturestart", "gesturechange"]) {
    surface.addEventListener(
      name,
      (e) => {
        if (gesture) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      },
      { ...options, passive: false },
    );
  }
  spaceKey(
    surface,
    signal,
    () => !menu && !draft && !busy && !gesture,
    (held) => {
      space = held;
    },
    () => selected,
  );
  window.addEventListener(
    "blur",
    () => {
      if (gesture && !history.busy) cancel();
    },
    options,
  );
  surface.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing || draft || menu) return;
      const mod = e.ctrlKey || e.metaKey,
        k = e.key.toLowerCase();
      const action = canvasShortcut(e, k);
      const nudge =
        !mod && !e.altKey && selected.length && k.startsWith("arrow");
      if (!action && !nudge && k !== "escape" && !gesture) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (k === "escape") {
        if ((gesture || busy) && !history.busy) cancel();
        else if (!busy) run("clear");
      } else if (nudge && !gesture && !busy) {
        const d = e.shiftKey ? 10 : 1;
        const after = translate(
          selected,
          k === "arrowleft" ? -d : k === "arrowright" ? d : 0,
          k === "arrowup" ? -d : k === "arrowdown" ? d : 0,
        );
        void execute(() => apply({ before: selected, after, nudge: true }));
      } else if (action) run(action);
    },
    options,
  );
  const links: import("../graph/Connections").Hooks = {
    state,
    hit,
    clear: () => select([]),
  };
  let lastTheme = state().dark;
  const port = attachAdvanced(
    {
      state,
      selection: () => selected,
      select,
      hit,
      run,
      surface,
      data,
      schedule,
      signal,
      connections: links,
      position: (p) => (p ? at(screenPoint(p)) : state().c),
      ready: () => !gesture && !draft && !busy && !history.busy && alive(),
      top: (n) => edge(data, n),
      commit: (cmd) => {
        busy = true;
        return apply(cmd).finally(() => {
          busy = false;
          update();
        });
      },
    },
    move,
    error,
  );
  update();
  bindFiles(port, () => run("paste"));
  connect(
    data.target.board,
    ({ shape: p, locate }) => {
      centerNote(p);
      select(p.cluster ? [] : [p]);
      if (!locate) open(p, 2, p);
      else visited(p);
    },
    signal,
  );
  return {
    base(rows: Shape[]) {
      return gesture?.active && gesture.mode !== "marquee"
        ? rows.filter((p) => !ids.has(p.id))
        : rows;
    },
    paint(rows: Shape[]) {
      draft?.position?.();
      const v = state();
      if (lastTheme !== v.dark) {
        lastTheme = v.dark;
        update();
      }
      const first = rows.findIndex(
        (p) => p.vector || p.org?.kind || (v.c.zoom >= 0.48 && p.card),
      );
      const ctx = labels.begin(v.size, first !== -1);
      if (ctx) cards(layout, ctx, rows, v, false, first);
      if (raf) cancelAnimationFrame(raf);
      draw();
    },
    dispose() {
      cancelAnimationFrame(focusFrame);
      cancelAnimationFrame(raf);
      feedback.dispose();
      labels.dispose();
      if (gesture && surface.hasPointerCapture(gesture.id))
        surface.releasePointerCapture(gesture.id);
    },
  };
}
