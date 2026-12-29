import { files, type FileBadge } from "../native/files";
import type { Shape } from "../canvas/geometry";
import type { BoardPort } from "./bridge";

export function size(n: number) {
  if (n < 1024) return n + " B";
  const k = Math.min(4, Math.floor(Math.log(n) / Math.log(1024)));
  return (
    (n / 1024 ** k).toFixed(1) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][k]
  );
}
export function type(media: string) {
  return media === "application/pdf"
    ? "PDF"
    : media.startsWith("image/")
      ? "Image"
      : media.startsWith("audio/")
        ? "Audio"
        : media.startsWith("video/")
          ? "Video"
          : media.includes("zip") || media.includes("7z")
            ? "Archive"
            : media === "text/plain"
              ? "Text"
              : "File";
}
type Entry = { canvas?: HTMLCanvasElement; ready: Promise<void> };
const cache = new Map<string, Entry>();
const updates = new Map<string, FileBadge>();
const waiting: (() => void)[] = [];
let running = 0;
function pump() {
  while (running < 2 && waiting.length) waiting.shift()!();
}
export function clear() {
  cache.clear();
  updates.clear();
}
export function latest(badge: FileBadge) {
  const fresh = updates.get(badge.id);
  return fresh && fresh.revision >= badge.revision ? fresh : badge;
}
export function refresh(file: FileBadge) {
  if (latest(file).revision > file.revision) return;
  if (updates.size >= 128) updates.delete(updates.keys().next().value!);
  updates.set(file.id, file);
}
export function thumbnail(workspace: string, file: FileBadge) {
  if (
    !["image/png", "image/jpeg"].includes(file.media) ||
    file.bytes > 8 * 1024 * 1024 ||
    file.status !== "available"
  )
    return;
  const key = workspace + file.id + ":" + file.revision;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  if (waiting.length >= 110) return;
  if (cache.size >= 112) cache.delete(cache.keys().next().value!);
  const entry: Entry = {
    ready: new Promise<void>((done) => {
      waiting.push(() => {
        if (cache.get(key) !== entry) {
          done();
          return;
        }
        running++;
        void files(workspace)
          .thumbnail(file)
          .then((data) => {
            if (data.byteLength !== 112 * 80 * 4 || cache.get(key) !== entry)
              return;
            const canvas = document.createElement("canvas");
            canvas.width = 112;
            canvas.height = 80;
            canvas
              .getContext("2d")!
              .putImageData(
                new ImageData(new Uint8ClampedArray(data), 112, 80),
                0,
                0,
              );
            entry.canvas = canvas;
          })
          .catch(() => {})
          .finally(() => {
            running--;
            done();
            pump();
          });
      });
    }),
  };
  cache.set(key, entry);

  pump();
  return entry;
}
const watched = new WeakSet<Entry>();
export function draw(
  ctx: CanvasRenderingContext2D,
  p: Shape,
  dark: boolean,
  original: FileBadge,
  port: BoardPort,
  allow: boolean,
) {
  const f = latest(original);
  const preview = allow ? thumbnail(port.data.target.workspace, f) : undefined;
  if (preview && !watched.has(preview)) {
    watched.add(preview);
    void preview.ready.then(() => {
      if (!port.signal.aborted) port.schedule();
    });
  }
  const category = type(f.media);
  const ink = dark ? "#eef5f4" : "#193630",
    accent = dark ? "#7ce0c0" : "#116c57";
  ctx.fillStyle = ink;
  ctx.font = "600 15px system-ui";
  ctx.fillText(p.card!.title, 15, 28);
  if (preview?.canvas) ctx.drawImage(preview.canvas, 14, 40, 78, 56);
  else {
    ctx.fillStyle = dark ? "#29483f" : "#def1eb";
    ctx.beginPath();
    ctx.roundRect(15, 40, 64, 49, 7);
    ctx.fill();
    ctx.fillStyle = accent;
    ctx.font = "bold 12px system-ui";
    ctx.fillText(
      (
        {
          Audio: "♫",
          Video: "▶",
          Image: "▧",
          Archive: "▤",
          Text: "¶",
        } as Record<string, string>
      )[category] ?? "▱",
      40,
      57,
    );
    ctx.textAlign = "center";
    ctx.fillText(category, 47, 78);
    ctx.textAlign = "start";
  }
  ctx.fillStyle = ink;
  ctx.font = "13px system-ui";
  ctx.fillText(category + " · " + size(f.bytes), 99, 56);
  ctx.fillStyle =
    f.status === "available" ? accent : dark ? "#ffa8a8" : "#a63030";
  ctx.fillText(
    f.status === "available"
      ? f.linked
        ? "Linked · Available"
        : "Managed · Available"
      : f.status.toUpperCase(),
    99,
    80,
  );
}
