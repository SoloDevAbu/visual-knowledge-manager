import type { BoardPort } from "../assets/bridge";
import type { Point, Shape } from "../canvas/geometry";
export type Intent = {
  id?: string;
  url?: string;
  point?: Point;
  privacy?: boolean;
};
export function library(detail: Intent = {}) {
  window.dispatchEvent(new CustomEvent("vkm-links", { detail }));
}
export function standalone(raw: string) {
  const text = raw.trim();
  if (
    text.length > 4096 ||
    !/^https?:\/\/[^/]/i.test(text) ||
    /[\s\\]/.test(text)
  )
    return;
  try {
    const u = new URL(text);
    if (!u.username && !u.password) return text;
  } catch {
    return;
  }
}
export function transfers(port: BoardPort, paste: () => void) {
  const { surface, signal } = port;
  const opts = { signal };
  let timer: number | undefined;
  surface.addEventListener(
    "keydown",
    (e) => {
      if (
        !e.isComposing &&
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "v" &&
        port.ready()
      ) {
        // Some webviews omit paste events on a non-editable surface.
        clearTimeout(timer);
        timer = window.setTimeout(() => {
          if (port.ready() && document.activeElement === surface) paste();
        }, 150);
      }
    },
    opts,
  );
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  surface.addEventListener(
    "paste",
    (e) => {
      clearTimeout(timer);
      if (!port.ready() || e.target !== surface) return;
      e.preventDefault();
      const raw = e.clipboardData?.getData("text/plain") ?? "";
      const url = standalone(raw);
      if (url) library({ url, point: port.position() });
      else if (!raw || raw === "VKM canvas selection") paste();
    },
    opts,
  );
  surface.addEventListener(
    "dragover",
    (e) => {
      if (
        e.dataTransfer?.types.some(
          (t) => t === "text/uri-list" || t === "text/plain",
        )
      )
        e.preventDefault();
    },
    opts,
  );
  surface.addEventListener(
    "drop",
    (e) => {
      e.preventDefault();
      if (!port.ready() || !e.dataTransfer || e.dataTransfer.files.length)
        return;
      const value =
        e.dataTransfer
          .getData("text/uri-list")
          .split(/\r?\n/)
          .filter((s) => s && !s.startsWith("#"))
          .join("\n") || e.dataTransfer.getData("text/plain");
      const url = standalone(value);
      if (url)
        library({ url, point: port.position({ x: e.clientX, y: e.clientY }) });
    },
    opts,
  );
}
let brush: typeof import("./bookPaint") | undefined;
let loading = false;
export function drawLink(
  ctx: CanvasRenderingContext2D,
  p: Shape,
  dark: boolean,
  port: BoardPort,
  allow: boolean,
) {
  if (brush) brush.draw(ctx, p, dark, port, allow);
  else if (!loading) {
    loading = true;
    void import("./bookPaint")
      .then((m) => {
        brush = m;
        if (!port.signal.aborted) port.schedule();
      })
      .finally(() => {
        loading = false;
      });
  }
}

export function canvasShortcut(e: KeyboardEvent, k: string) {
  const shortcuts: Record<string, string> = {
    a: "all",
    d: "duplicate",
    c: "copy",
    x: "cut",

    z: e.shiftKey ? "redo" : "undo",
    y: "redo",
    g: e.shiftKey ? "ungroup" : "group",
  };
  return e.metaKey || e.ctrlKey
    ? shortcuts[k]
    : k === "delete" || k === "backspace"
      ? "delete"
      : k === "enter"
        ? "edit"
        : k === "contextmenu" || (k === "f10" && e.shiftKey)
          ? "more"
          : "";
}
export function markCopy() {
  void navigator.clipboard?.writeText("VKM canvas selection").catch(() => {});
}
