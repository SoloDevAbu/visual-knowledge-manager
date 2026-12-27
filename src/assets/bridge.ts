import type { Data } from "../canvas/commands";
import type { Point, Shape } from "../canvas/geometry";
import type { Command } from "../canvas/history";
import type { FileBadge, Batch } from "../native/files";
export type BoardPort = {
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
  kind: "library" | "pick" | "drop" | "card";
  shape?: Shape;
  batch?: Batch;
  error?: string;
  point?: Point;
  owner?: AbortSignal;
};
export let active: BoardPort | undefined;
let painter: typeof import("./filePaint") | undefined;
let loading = false;
export function bindFiles(port: BoardPort) {
  active = port;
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
export function launch(kind: Launch["kind"], shape?: Shape) {
  window.dispatchEvent(
    new CustomEvent("vkm-files", { detail: { kind, shape } }),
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
