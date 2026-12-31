import { timeline } from "../productivity/history";
import {
  fit,
  pan,
  viewport,
  zoomAt,
  type Camera,
  type Point,
} from "./geometry";
import { renderer } from "./renderer";
import { WindowLoader } from "./scene";

import type { Data } from "./commands";
import type { attach } from "./editing";
export function mount(
  root: HTMLElement,
  data: Data,
  initial: Camera,
  dark: boolean,
  fail: (error: unknown) => void,
  editing: typeof attach,
  ui: (node: React.ReactNode) => void,
  overscan = 160,
) {
  const surface = root.querySelector<HTMLElement>(".surface")!;
  const host = root.querySelector<HTMLElement>(".drawing")!;
  const percent = root.querySelector<HTMLElement>(".percentage")!;
  const grid = root.querySelector<HTMLButtonElement>('[data-action="grid"]')!;
  const density = root.querySelector<HTMLElement>(".density")!;
  const events = new AbortController();
  const options = { signal: events.signal };
  let c = initial;
  let size = { width: surface.clientWidth, height: surface.clientHeight };
  let saved = 0,
    frame = 0,
    disposed = false,
    change = 0,
    frames = 0;
  let timer: number | undefined;
  let dirtySince: number | undefined;
  let drag: { id: number; x: number; y: number } | undefined;
  function schedule() {
    if (!frame && !disposed) frame = requestAnimationFrame(paint);
  }
  const view = new WindowLoader((q) => data.viewport(q), schedule, fail);
  const output = renderer(host, schedule);
  const { workspace, board } = data.target;
  timeline.attach(
    { workspace, id: board, kind: "board" },
    () => c,
    ({ x, y, zoom }) => move({ ...c, x, y, zoom }),
    events.signal,
  );
  window.addEventListener(
    "inbox-changed",
    (e) => {
      view.reload();
      if ((e as CustomEvent).detail?.fit === board) action("fit");
    },
    options,
  );
  const editor = editing({
    surface,
    data,
    view,
    signal: events.signal,
    ui,
    schedule,
    fail,
    state: () => ({ c, size, dark }),
    move,
    centerNote: (p) => {
      if (frames) timeline.beforeFocus();
      move({ ...c, x: p.x + p.width / 2, y: p.y + p.height / 2, zoom: 1 });
    },
    pan: (dx, dy) => move(pan(c, dx, dy)),
    panning: () => !!drag,
  });
  function paint() {
    frame = 0;
    if (!size.width || !size.height || disposed) return;
    const start = performance.now();
    const bounds = viewport(c, size);
    view.update(bounds, viewport(c, size, overscan));
    const shapes = editor.base(view.scene.visible(bounds));
    const spacing = 24 * 2 ** -Math.floor(Math.log2(c.zoom));
    const step = spacing * c.zoom;
    surface.style.backgroundSize = step + "px " + step + "px";
    surface.style.backgroundPosition = [
      size.width / 2 - (c.x % spacing) * c.zoom - step / 2,
      size.height / 2 - (c.y % spacing) * c.zoom - step / 2,
    ]
      .map((n) => n + "px")
      .join(" ");
    surface.dataset.grid = String(c.grid);
    grid.setAttribute("aria-pressed", String(c.grid));
    const label =
      c.zoom < 0.0001
        ? "<0.01"
        : Number((100 * c.zoom).toFixed(c.zoom < 0.1 ? 2 : 0));
    if (percent.textContent !== label + "%") percent.textContent = label + "%";
    density.hidden = !view.limited;
    output.draw(shapes, c, size, dark);
    editor.paint(shapes);
    // Per-frame instrumentation is constant space and excludes GPU completion.
    surface.dataset.visible = String(shapes.length);
    surface.dataset.retained = String(view.scene.size);
    surface.dataset.cost = String(performance.now() - start);
    surface.dataset.frame = String(++frames);
  }
  function flush() {
    clearTimeout(timer);
    if (dirtySince === undefined) return;
    dirtySince = undefined;
    void data
      .save(c)
      .then(() => {
        if (!disposed) surface.dataset.saved = String(++saved);
      })
      .catch(fail);
  }
  function move(next: Camera) {
    change++;
    c = next;
    schedule();
    const now = performance.now();
    dirtySince ??= now;
    clearTimeout(timer);
    timer = window.setTimeout(
      flush,
      Math.min(250, Math.max(0, 1200 - (now - dirtySince))),
    );
  }
  function center() {
    return { x: size.width / 2, y: size.height / 2 };
  }
  function pointer(e: Point) {
    const rect = surface.getBoundingClientRect();
    return { x: e.x - rect.left, y: e.y - rect.top };
  }
  function action(name: string) {
    switch (name) {
      case "grid":
        move({ ...c, grid: !c.grid });
        break;
      case "in":
      case "out":
        move(zoomAt(c, size, name === "in" ? 1.25 : 0.8, center()));
        break;
      case "reset":
        move(fit(c, size, null));
        break;
      case "fit": {
        const token = ++change;
        void data
          .extent()
          .then((r) => {
            if (!disposed && token === change) move(fit(c, size, r));
          })
          .catch((e) => {
            if (!disposed && token === change) fail(e);
          });
        break;
      }
    }
  }
  root
    .querySelectorAll<HTMLButtonElement>("[data-action]")
    .forEach((btn) =>
      btn.addEventListener("click", () => action(btn.dataset.action!), options),
    );
  surface.addEventListener(
    "pointerdown",
    (e) => {
      if (drag || !(e.button === 0 || e.button === 1) || e.ctrlKey || e.metaKey)
        return;
      e.preventDefault();
      surface.focus({ preventScroll: true });
      surface.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      surface.dataset.drag = "true";
    },
    options,
  );
  surface.addEventListener(
    "pointermove",
    (e) => {
      if (drag?.id !== e.pointerId) return;
      move(pan(c, e.clientX - drag.x, e.clientY - drag.y));
      drag.x = e.clientX;
      drag.y = e.clientY;
    },
    options,
  );
  function release() {
    if (drag && surface.hasPointerCapture(drag.id))
      surface.releasePointerCapture(drag.id);
    drag = undefined;
    delete surface.dataset.drag;
  }
  surface.addEventListener("lostpointercapture", release, options);
  surface.addEventListener("pointerup", release, options);
  surface.addEventListener("pointercancel", release, options);
  surface.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? size.height : 1;
      const dy = e.deltaY * unit;
      // Pixel deltas don't carry a device type. Use fine/horizontal deltas for
      // scrolling, discrete wheel steps for zoom and Ctrl+wheel for pinch.
      const pinch = e.ctrlKey || e.metaKey;
      const scroll =
        e.deltaMode === 0 &&
        (e.deltaX !== 0 || Math.abs(dy) < 50 || !Number.isInteger(dy));
      if (!pinch && (scroll || e.shiftKey))
        move(
          pan(c, -(e.deltaX || (e.shiftKey ? dy : 0)), e.shiftKey ? 0 : -dy),
        );
      else
        move(
          zoomAt(
            c,
            size,
            Math.exp(Math.max(-1, Math.min(1, -dy * (pinch ? 0.01 : 0.002)))),
            pointer(e),
          ),
        );
    },
    { ...options, passive: false },
  );
  let previousScale = 1;
  surface.addEventListener(
    "gesturestart",
    (e) => {
      e.preventDefault();
      previousScale = 1;
    },
    options,
  );
  surface.addEventListener(
    "gesturechange",
    (e) => {
      e.preventDefault();
      const g = e as MouseEvent & { scale: number };
      if (g.scale > 0 && Number.isFinite(g.scale)) {
        move(
          zoomAt(
            c,
            size,
            g.scale / previousScale,
            Number.isFinite(g.clientX)
              ? pointer({ x: g.clientX, y: g.clientY })
              : center(),
          ),
        );
        previousScale = g.scale;
      }
    },
    options,
  );
  surface.addEventListener(
    "keydown",
    (e) => {
      if (e.altKey || e.metaKey || e.ctrlKey || e.isComposing) return;
      const distance = e.shiftKey ? 240 : 60;
      switch (e.key) {
        case "ArrowLeft":
          move(pan(c, distance, 0));
          break;
        case "ArrowRight":
          move(pan(c, -distance, 0));
          break;
        case "ArrowUp":
          move(pan(c, 0, distance));
          break;
        case "ArrowDown":
          move(pan(c, 0, -distance));
          break;
        case "+":
        case "=":
          action("in");
          break;
        case "-":
          action("out");
          break;
        case "0":
          action("reset");
          break;
        case "f":
        case "F":
          action("fit");
          break;
        case "g":
        case "G":
          action("grid");
          break;
        case " ":
          break;
        default:
          return;
      }
      e.preventDefault();
      e.stopPropagation();
    },
    options,
  );
  function resize() {
    size = { width: surface.clientWidth, height: surface.clientHeight };
    schedule();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(surface);
  window.addEventListener("resize", resize, options);
  let dpi: MediaQueryList;
  function resolution() {
    dpi = matchMedia("(resolution: " + window.devicePixelRatio + "dppx)");
    dpi.addEventListener("change", resolution, { once: true });
    resize();
  }
  resolution();
  window.addEventListener(
    "blur",
    () => {
      release();
      flush();
    },
    options,
  );
  window.addEventListener("pagehide", flush, options);
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) flush();
    },
    options,
  );
  return {
    theme(value: boolean) {
      if (dark === value) return;
      dark = value;
      schedule();
    },
    dispose() {
      disposed = true;
      change++;
      flush();
      release();
      events.abort();
      editor.dispose();
      dpi.removeEventListener("change", resolution);
      observer.disconnect();
      cancelAnimationFrame(frame);
      view.dispose();
      output.dispose();
    },
  };
}
