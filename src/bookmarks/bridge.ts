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
  signal.addEventListener("abort", () => brush?.clear(), { once: true });
  surface.addEventListener(
    "paste",
    (e) => {
      if (!port.ready() || e.target !== surface) return;
      e.preventDefault();
      const raw = e.clipboardData?.getData("text/plain") ?? "";
      const url = standalone(raw);
      if (url) {
        externalCopy();
        library({ url, point: port.position() });
      } else if (!raw) paste();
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
    v: internal ? "paste" : "",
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
// Keep copied cards entirely in memory. An immediate Ctrl/Cmd+V must
// not race a clipboard permission prompt or paste a previous system URL.
// Native copy/cut, switching applications and explicit URL copy return
// keyboard paste to the webview. The canvas menu always pastes cards.
let internal: AbortController | undefined;
export function externalCopy() {
  internal?.abort();
  internal = undefined;
}
export function markCopy() {
  externalCopy();
  internal = new AbortController();
  const options = { signal: internal.signal, capture: true };
  window.addEventListener("blur", externalCopy, { signal: internal.signal });
  document.addEventListener("copy", externalCopy, options);
  document.addEventListener("cut", externalCopy, options);
  document.addEventListener("visibilitychange", externalCopy, options);
}
