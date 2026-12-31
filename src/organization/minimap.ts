import type { Advanced } from "../canvas/advanced";
import { viewport, type Point, type Rect } from "../canvas/geometry";

export const width = 176,
  height = 108;
export function projection(b: Rect) {
  const x = (b.left + b.right) / 2,
    y = (b.top + b.bottom) / 2;
  const scale = Math.min(
    (width - 16) / Math.max(b.right - b.left, 1),
    (height - 16) / Math.max(b.bottom - b.top, 1),
  );
  return {
    scale,
    project: (p: Point) => ({
      x: (p.x - x) * scale + width / 2,
      y: (p.y - y) * scale + height / 2,
    }),
    world: (p: Point) => ({
      x: (p.x - width / 2) / scale + x,
      y: (p.y - height / 2) / scale + y,
    }),
  };
}

// The bitmap only changes after a commit. Panning updates the viewport
// outline, using the same inverse projection for click and keyboard jumps.
export function minimap(port: Advanced, close: () => void) {
  const host = document.createElement("div"),
    canvas = document.createElement("canvas"),
    outline = document.createElement("i"),
    button = document.createElement("button");
  host.className = "board-map";
  canvas.tabIndex = 0;
  canvas.ariaLabel = "Board minimap";
  canvas.title = "Click to navigate or use arrow keys";
  button.ariaLabel = "Close minimap";
  button.textContent = "×";
  button.onclick = close;
  host.append(canvas, outline, button);
  port.surface.parentElement!.append(host);
  const ratio = Math.min(2, devicePixelRatio);
  canvas.width = Math.ceil(width * ratio);
  canvas.height = Math.ceil(height * ratio);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(ratio, ratio);
  let current: ReturnType<typeof projection> | undefined,
    version: string | undefined,
    loading = false,
    timer = 0,
    disposed = false;
  function position() {
    if (!current || disposed) return;
    const { c, size } = port.state(),
      v = viewport(c, size);
    const a = current.project({ x: v.left, y: v.top }),
      b = current.project({ x: v.right, y: v.bottom });
    const l = Math.max(0, Math.min(width - 3, a.x)),
      t = Math.max(0, Math.min(height - 3, a.y));
    outline.style.transform = "translate(" + l + "px," + t + "px)";
    outline.style.width = Math.max(3, Math.min(width, b.x) - l) + "px";
    outline.style.height = Math.max(3, Math.min(height, b.y) - t) + "px";
  }
  async function refresh() {
    if (loading || disposed) return;
    const token = version;
    loading = true;
    try {
      const [rows, extent] = await Promise.all([
        port.map(),
        port.data.extent(),
      ]);
      if (token !== version || disposed) return;
      outline.hidden = false;
      current = projection(
        extent ?? viewport(port.state().c, port.state().size),
      );
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = "#658e97";
      for (const row of rows) {
        const p = current.project(row);
        ctx.fillRect(
          p.x,
          p.y,
          Math.max(1, current.scale * row.width),
          Math.max(1, current.scale * row.height),
        );
      }
      if (rows.length === 5000)
        canvas.title = "Overview of up to 5,000 elements";
      position();
    } catch {
      if (token !== version || disposed) return;
      current = undefined;
      outline.hidden = true;
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = "#9a6161";
      ctx.fillText("Minimap unavailable", 22, height / 2);
    } finally {
      loading = false;
      if (!disposed && token !== version) queue();
    }
  }
  canvas.onpointerdown = (e) => {
    if (!current || !port.ready()) return;
    const b = canvas.getBoundingClientRect();
    port.panTo(
      current.world({
        x: ((e.clientX - b.left) * width) / b.width,
        y: ((e.clientY - b.top) * height) / b.height,
      }),
    );
  };
  canvas.onkeydown = (e) => {
    if (!current || !port.ready()) return;
    if (e.key === "Escape") {
      close();
      return;
    }
    if (!e.key.startsWith("Arrow")) return;
    const p = current.project(port.state().c);
    if (e.key === "ArrowLeft") p.x -= 10;
    if (e.key === "ArrowRight") p.x += 10;
    if (e.key === "ArrowUp") p.y -= 10;
    if (e.key === "ArrowDown") p.y += 10;
    port.panTo(current.world(p));
    e.preventDefault();
    e.stopPropagation();
  };
  function queue() {
    clearTimeout(timer);
    timer = window.setTimeout(refresh, 120);
  }
  function paint() {
    const revision = port.surface.dataset.edits ?? "";
    if (revision !== version) {
      const first = version === undefined;
      version = revision;
      if (first) void refresh();
      else if (!loading) queue();
    }
    position();
  }
  paint();
  return {
    paint,
    dispose() {
      disposed = true;
      clearTimeout(timer);
      host.remove();
      canvas.width = 1;
    },
  };
}
