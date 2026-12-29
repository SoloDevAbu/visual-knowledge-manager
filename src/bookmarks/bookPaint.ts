import { active, type BoardPort } from "../assets/bridge";
import type { Shape } from "../canvas/geometry";
import { pixels, type Entry, type Badge } from "../native/bookmarks";

type Tile = { canvas?: HTMLCanvasElement; ready: Promise<void> };
const tiles = new Map<string, Tile>();
const updates = new Map<string, Entry>();
const queue: (() => void)[] = [];
let running = 0;
function pump() {
  while (running < 3 && queue.length) queue.shift()!();
}
export function clear() {
  tiles.clear();
  updates.clear();
}
export function invalidate(workspace: string, entry: Entry) {
  if ((updates.get(workspace + entry.id)?.revision ?? 0) > entry.revision)
    return;
  if (updates.size >= 128) updates.delete(updates.keys().next().value!);
  updates.set(workspace + entry.id, entry);
  for (const hash of [entry.image, entry.icon]) {
    if (hash && !tiles.get(workspace + hash)?.canvas)
      tiles.delete(workspace + hash);
  }
  if (active?.data.target.workspace === workspace) active.schedule();
}
export function tile(w: string, id: string, key: string | null, icon: boolean) {
  if (!key) return;
  const index = w + key;
  const hit = tiles.get(index);
  if (hit) {
    tiles.delete(index);
    tiles.set(index, hit);
    return hit;
  }
  if (queue.length >= 128) return;
  if (tiles.size >= 160) tiles.delete(tiles.keys().next().value!);
  const t: Tile = {
    ready: new Promise<void>((done) => {
      queue.push(() => {
        if (tiles.get(index) !== t) {
          done();
          return;
        }
        running++;
        void pixels(w, id, key, icon)
          .then((data) => {
            const width = icon ? 32 : 224,
              height = icon ? 32 : 128;
            if (
              data.byteLength !== width * height * 4 ||
              tiles.get(index) !== t
            )
              return;
            const c = document.createElement("canvas");
            c.width = width;
            c.height = height;
            c.getContext("2d")!.putImageData(
              new ImageData(new Uint8ClampedArray(data), width, height),
              0,
              0,
            );
            t.canvas = c;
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
  tiles.set(index, t);
  pump();
  return t;
}
const watched = new WeakSet<Tile>();
export function draw(
  ctx: CanvasRenderingContext2D,
  p: Shape,
  dark: boolean,
  port: BoardPort,
  allow: boolean,
) {
  const w = port.data.target.workspace,
    card = p.card!,
    original = card.bookmark!;
  const last = updates.get(w + p.item);
  const fresh = last && last.revision >= original.revision ? last : undefined;
  const b: Badge = fresh ?? original;
  const take = (icon: boolean) => {
    const t = allow
      ? tile(w, p.item, icon ? b.icon : b.image, icon)
      : undefined;
    if (t && !watched.has(t)) {
      watched.add(t);
      void t.ready.then(() => {
        if (!port.signal.aborted) port.schedule();
      });
    }
    return t?.canvas;
  };
  const accent = dark ? "#8adbc0" : "#136952",
    ink = dark ? "#edf4f2" : "#19332f",
    muted = dark ? "#afc8c1" : "#50655e";
  const wide = p.height >= 144 && p.width >= 248,
    icon = take(true);
  if (icon) ctx.drawImage(icon, 15, 13, 16, 16);
  else {
    ctx.fillStyle = accent;
    ctx.font = "bold 17px system-ui";
    ctx.fillText("◎", 14, 26);
  }
  ctx.font = "600 12px system-ui";
  ctx.fillStyle = accent;
  ctx.fillText(b.domain, 38, 26);
  let left = 15;
  if (wide) {
    const img = take(false);
    ctx.fillStyle = dark ? "#2b4841" : "#dff1eb";
    ctx.beginPath();
    ctx.roundRect(15, 40, 98, 76, 7);
    ctx.fill();
    if (img) ctx.drawImage(img, 15, 50, 98, 56);
    else {
      ctx.fillStyle = accent;
      ctx.font = "32px system-ui";
      ctx.fillText("↗", 51, 89);
    }
    left = 125;
  }
  ctx.fillStyle = ink;
  ctx.font = "600 15px system-ui";
  ctx.fillText(fresh?.title ?? card.title, left, 54);
  ctx.font = "13px system-ui";
  ctx.fillStyle = muted;
  const description = fresh?.description ?? card.text;
  if (wide || p.height > 108) {
    let line = "",
      y = 77;
    for (const word of description.slice(0, 100).split(" ")) {
      if (
        line &&
        ctx.measureText(line + " " + word).width > p.width - left - 15
      ) {
        ctx.fillText(line, left, y);
        line = "";
        y += 17;
        if (y > p.height - 34) break;
      }
      line += line ? " " + word : word;
    }
    if (line && y <= p.height - 34) ctx.fillText(line, left, y);
  }
  if (p.height > 86) {
    ctx.fillStyle = accent;
    ctx.font = "500 11px system-ui";
    ctx.fillText("●  " + b.status, 15, p.height - 14);
  }
}
