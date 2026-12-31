import type { Rect, Shape, Size } from "../canvas/geometry";
import { bounds } from "../canvas/geometry";
export type Format = "png" | "jpeg" | "pdf";
export type Options = {
  format: Format;
  scope: "board" | "selection" | "region" | "frame" | "presentation";
  frame: string;
  region: Rect;
  scale: number;
  quality: number;
  background: string;
  transparent: boolean;
  grid: boolean;
  padding: number;
  margin: number;
  paper: "A4" | "Letter" | "A3";
  landscape: boolean;
  poster: boolean;
  dark: boolean;
};
export type SceneInfo = { board: Rect; selected?: Rect; frames: Shape[] };
export type Sheet = Size & {
  // Width and height are encoded pixels. The world origin may fall in padding.
  x: number;
  y: number;
  zoom: number;
  clip: Rect;
  paper?: Size;
};
export function defaults(info: SceneInfo, dark: boolean): Options {
  return {
    format: "png",
    scope: "board",
    frame: info.frames[0]?.id ?? "",
    region: info.board,
    scale: 1,
    quality: 92,
    background: dark ? "#15191a" : "#fafbf9",
    transparent: false,
    grid: false,
    padding: 24,
    margin: 24,
    paper: "A4",
    landscape: true,
    poster: false,
    dark,
  };
}
export const paperSizes = {
  A4: [595.28, 841.89],
  Letter: [612, 792],
  A3: [841.89, 1190.55],
} as const;
export function plan(s: SceneInfo, o: Options): Sheet[] {
  const pdf = o.format === "pdf";
  if (!(
    o.scale >= 0.1 &&
    o.scale <= 8 &&
    o.padding >= 0 &&
    o.padding <= 1024 &&
    o.margin >= 0 &&
    o.margin <= 144 &&
    o.quality >= 1 &&
    o.quality <= 100
  ))
    throw Error("Check scale, quality, padding and margins.");
  const clips =
    o.scope === "presentation"
      ? s.frames.map((f) => bounds([f]))
      : o.scope === "frame"
        ? s.frames.filter((f) => f.id === o.frame).map((f) => bounds([f]))
        : [
            o.scope === "selection"
              ? s.selected
              : o.scope === "region"
                ? o.region
                : s.board,
          ];
  if (!clips.length || (!pdf && clips.length > 1))
    throw Error("Choose a frame or use PDF for a presentation.");
  const sheets: Sheet[] = [];
  let pixels = 0;
  for (const clip of clips) {
    if (
      !clip ||
      !Object.values(clip).every(
        (n) => Number.isFinite(n) && Math.abs(n) <= 5e12,
      ) ||
      clip.left >= clip.right ||
      clip.top >= clip.bottom
    )
      throw Error("Choose an area with positive width and height.");
    const w = clip.right - clip.left + 2 * o.padding,
      h = clip.bottom - clip.top + 2 * o.padding;
    const x = clip.left - o.padding,
      y = clip.top - o.padding;
    if (!pdf) {
      const width = Math.ceil(w * o.scale),
        height = Math.ceil(h * o.scale);
      if (Math.max(width, height) > 32768 || width * height > 128e6)
        throw Error(
          "Image exceeds 32,768 px per side or 128 MP. Reduce scale, crop or use a fitted PDF.",
        );
      sheets.push({ width, height, x, y, zoom: o.scale, clip });
      continue;
    }
    const [short, long] = paperSizes[o.paper],
      paper = o.landscape
        ? { width: long, height: short }
        : { width: short, height: long };
    const pxPerPt = (o.scale * 96) / 72;
    const width = Math.ceil(paper.width * pxPerPt),
      height = Math.ceil(paper.height * pxPerPt);
    const areaWidth = width - 2 * o.margin * pxPerPt,
      areaHeight = height - 2 * o.margin * pxPerPt;
    const poster = o.poster && o.scope !== "presentation";
    const zoom = poster ? o.scale : Math.min(areaWidth / w, areaHeight / h);
    const columns = poster ? Math.ceil((w * zoom) / areaWidth) : 1,
      rows = poster ? Math.ceil((h * zoom) / areaHeight) : 1;
    pixels += width * height * columns * rows;
    if (pixels > 40e6 || sheets.length + columns * rows > 100)
      throw Error(
        "PDF exceeds 40 MP or 100 pages. Reduce resolution, use fit-to-page or export individual frames.",
      );
    for (let row = 0; row < rows; row++)
      for (let col = 0; col < columns; col++) {
        const left = x + (col * areaWidth) / zoom,
          top = y + (row * areaHeight) / zoom;
        const pageClip = poster
          ? {
              left: Math.max(clip.left, left),
              top: Math.max(clip.top, top),
              right: Math.min(clip.right, left + areaWidth / zoom),
              bottom: Math.min(clip.bottom, top + areaHeight / zoom),
            }
          : clip;
        sheets.push({
          width,
          height,
          paper,
          zoom,
          x: poster
            ? left - (o.margin * pxPerPt) / zoom
            : x + (w - width / zoom) / 2,
          y: poster
            ? top - (o.margin * pxPerPt) / zoom
            : y + (h - height / zoom) / 2,
          clip: pageClip,
        });
      }
  }
  return sheets;
}
export function crop(
  sheet: Sheet,
  x: number,
  y: number,
  w: number,
  h: number,
): Rect | undefined {
  const { clip, zoom } = sheet;
  const left = Math.max(clip.left, sheet.x + x / zoom),
    top = Math.max(clip.top, sheet.y + y / zoom),
    right = Math.min(clip.right, sheet.x + (x + w) / zoom),
    bottom = Math.min(clip.bottom, sheet.y + (y + h) / zoom);
  if (left < right && top < bottom) return { left, top, right, bottom };
}
