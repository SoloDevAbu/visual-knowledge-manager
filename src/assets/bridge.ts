import { transfers } from "../bookmarks/bridge";
import type { Data } from "../canvas/commands";
import type { Point, Shape } from "../canvas/geometry";
import type { Command } from "../canvas/history";
import type { FileBadge, Batch } from "../native/files";
export type BoardPort = {
  selection?: () => Shape[];
  connections?: import("../graph/Connections").Hooks;
  surface: HTMLElement;
  data: Data;
  signal: AbortSignal;
  schedule: () => void;
  position: (p?: Point) => Point;
  ready: () => boolean;
  commit: (cmd: Command) => Promise<unknown>;
  top: (n: number) => Promise<number>;
};
export type Launch = {
  kind: "library" | "pick" | "drop" | "card" | "preview";
  shape?: Shape;
  asset?: string;
  batch?: Batch;
  error?: string;
  point?: Point;
  owner?: AbortSignal;
};
export let active: BoardPort | undefined;
let painter: typeof import("./filePaint") | undefined;
let loading = false;
export function bindFiles(port: BoardPort, paste: () => void) {
  active = port;
  transfers(port, paste);
  if (port.connections)
    void import("../graph/Connections").then((m) => {
      if (!port.signal.aborted) m.install(port, port.connections!);
    });
  port.signal.addEventListener(
    "abort",
    () => {
      if (active === port) {
        active = undefined;
        painter?.clear();
      }
    },
    { once: true },
  );
}
export function launch(kind: Launch["kind"], shape?: Shape, asset?: string) {
  window.dispatchEvent(
    new CustomEvent("vkm-files", { detail: { kind, shape, asset } }),
  );
}
export function fileLabel(
  ctx: CanvasRenderingContext2D,
  p: Shape,
  dark: boolean,
  file: FileBadge,
  preview: boolean,
) {
  if (!active) return;
  if (painter) painter.draw(ctx, p, dark, file, active, preview);
  else if (!loading) {
    loading = true;
    void import("./filePaint")
      .then((m) => {
        painter = m;
        active?.schedule();
      })
      .catch(() => {
        loading = false;
      });
  }
}

// A tap previews. Once the pointer goes down, Space belongs to panning.
export function spaceKey(
  surface: HTMLElement,
  signal: AbortSignal,
  enabled: () => boolean,
  set: (held: boolean) => void,
  selection: () => Shape[],
) {
  let tap = false;
  function release() {
    tap = false;
    set(false);
    delete surface.dataset.space;
  }
  window.addEventListener(
    "keydown",
    (e) => {
      if (
        e.key === " " &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.repeat &&
        enabled() &&
        (e.target === surface || e.target === document.body)
      ) {
        e.preventDefault();
        tap = true;
        set(true);
        surface.dataset.space = "true";
        surface.style.cursor = "";
      }
    },
    { signal, capture: true },
  );
  window.addEventListener(
    "pointerdown",
    () => {
      tap = false;
    },
    { signal, capture: true },
  );
  window.addEventListener(
    "keyup",
    (e) => {
      if (e.key !== " ") return;
      const rows = selection();
      if (tap && enabled() && rows.length === 1 && rows[0]?.card?.file)
        launch("preview", rows[0]);
      release();
    },
    { signal },
  );
  window.addEventListener("blur", release, { signal });
}
