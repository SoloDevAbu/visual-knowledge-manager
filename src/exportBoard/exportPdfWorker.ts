import {
  PDFDocument,
  type PDFPage,
  clip,
  endPath,
  pushGraphicsState,
  popGraphicsState,
  rectangle,
  rgb,
} from "pdf-lib";
import { route, tones } from "../graph/paths";
import type { Wire } from "../native/graph";
import type { Point } from "../canvas/geometry";
import type { Sheet } from "./plan";
import type { Tile } from "./render";

export type Job =
  | { op: "page"; sheet: Sheet; background: string }
  | { op: "wires"; batch: Wire[] }
  | { op: "tile"; png: ArrayBuffer; tile: Tile }
  | { op: "save" };

let document: PDFDocument | undefined, page: PDFPage, sheet: Sheet;
let factorX = 1,
  factorY = 1,
  wireCount = 0;
function color(hex: string) {
  const c = parseInt(hex.slice(1), 16);
  return rgb((c >> 16) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255);
}
// SVG paths in pdf-lib have a top-left origin. Translate once and keep the
// original world coordinates near zero, even for distant negative frames.
function wire(w: Wire) {
  const s = w.style;
  const pts = route(w.a, w.b, s.route).map(({ x, y }) => ({
    x: x - sheet.x,
    y: y - sheet.y,
  }));
  const start = pts[0]!,
    end = pts.at(-1)!;
  const ink = color(tones[s.color]!);
  const base = { x: 0, y: page.getHeight(), scale: factorX * sheet.zoom };
  const path = pts
    .map(
      (p, i) =>
        (i === 0
          ? "M"
          : i === 1 && pts.length === 3
            ? "Q"
            : i === 2 && pts.length === 3
              ? " "
              : "L") +
        p.x +
        " " +
        p.y,
    )
    .join(" ");
  page.drawSvgPath(path, {
    ...base,
    borderColor: ink,
    borderWidth: s.width,
    borderDashArray: s.dash === 1 ? [8, 5] : s.dash === 2 ? [2, 4] : [],
  });
  function arrow(a: Point, b: Point) {
    const t = Math.atan2(b.y - a.y, b.x - a.x),
      d = 8 + s.width;
    const edges = [-0.45, 0.45].map(
      (offset) =>
        "L" +
        (b.x - d * Math.cos(t + offset)) +
        " " +
        (b.y - d * Math.sin(t + offset)),
    );
    page.drawSvgPath("M" + b.x + " " + b.y + " " + edges.join(" ") + " Z", {
      ...base,
      color: ink,
    });
  }
  arrow(pts.at(-2)!, end);
  if (s.both) arrow(pts[1]!, start);
}
async function perform(job: Job) {
  document ??= await PDFDocument.create();
  if (job.op === "save") {
    page.pushOperators(popGraphicsState());
    const bytes = await document.save({ addDefaultPage: false });
    self.postMessage(bytes, { transfer: [bytes.buffer] });
    return;
  }
  if (job.op === "page") {
    if (page) page.pushOperators(popGraphicsState());
    sheet = job.sheet;
    const { width, height } = sheet.paper!;
    page = document.addPage([width, height]);
    factorX = width / sheet.width;
    factorY = height / sheet.height;
    page.drawRectangle({
      x: 0,
      y: 0,
      width,
      height,
      color: color(job.background),
    });
    const { left, top, right, bottom } = sheet.clip,
      z = sheet.zoom;
    page.pushOperators(
      pushGraphicsState(),
      rectangle(
        (left - sheet.x) * factorX * z,
        height - (bottom - sheet.y) * factorY * z,
        Math.max(0, right - left) * factorX * z,
        Math.max(0, bottom - top) * factorY * z,
      ),
      clip(),
      endPath(),
    );
  } else if (job.op === "wires") {
    wireCount += job.batch.length;
    if (wireCount > 25000)
      throw Error(
        "PDF exceeds 25,000 drawn connectors. Export fewer frames or use PNG.",
      );
    for (const w of job.batch) wire(w);
  } else {
    const image = await document.embedPng(job.png);
    await image.embed();
    const { x, y, width, height } = job.tile;
    page.drawImage(image, {
      x: x * factorX,
      y: page.getHeight() - (y + height) * factorY,
      width: width * factorX,
      height: height * factorY,
    });
  }
  self.postMessage(null);
}
self.onmessage = (e: MessageEvent<Job>) => {
  void perform(e.data).catch((error: unknown) =>
    self.postMessage(
      error instanceof Error && error.message.startsWith("PDF exceeds")
        ? error.message
        : "Could not encode PDF. Reduce resolution or page count.",
    ),
  );
};
