import {
  startOutput,
  writeOutput,
  finishOutput,
  cancelOutput,
} from "../native/transfer";
import type { Source, Tile } from "./render";
import type { Sheet, Options } from "./plan";
import type { Job } from "./exportPdfWorker";
import { useTheme } from "../state/theme";

function createWorker(signal: AbortSignal) {
  const worker = new Worker(new URL("./exportPdfWorker.ts", import.meta.url), {
    type: "module",
  });
  return {
    send(job: Job) {
      signal.throwIfAborted();
      return new Promise<Uint8Array | null>((resolve, reject) => {
        const abort = () => {
          worker.terminate();
          reject("cancelled");
        };
        signal.addEventListener("abort", abort, { once: true });
        worker.onmessage = ({
          data,
        }: MessageEvent<Uint8Array | null | string>) => {
          signal.removeEventListener("abort", abort);
          if (typeof data === "string") reject(Error(data));
          else resolve(data);
        };
        worker.onerror = () => {
          signal.removeEventListener("abort", abort);
          reject(Error("PDF worker unavailable. Reopen export or choose PNG."));
        };
        worker.postMessage(job, job.op === "tile" ? [job.png] : []);
      });
    },
    close: () => worker.terminate(),
  };
}
export function fileName(title: string, format: Options["format"]) {
  // Keep the suggested basename portable, including on Windows.
  const stem = Array.from(title.normalize("NFC"), (c) =>
    c.charCodeAt(0) < 32 || /[<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/u.test(c)
      ? "_"
      : c,
  )
    .slice(0, 54)
    .join("")
    .trim()
    .replace(/^[. ]+|[. ]+$/g, "");
  const base =
    stem && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(stem)
      ? stem
      : "Board";
  return base + "." + (format === "jpeg" ? "jpg" : format);
}
export async function encode(
  data: Source,
  pages: Sheet[],
  o: Options,
  name: string,
  signal: AbortSignal,
  report: (n: number) => void,
) {
  const { width, height } = pages[0]!;
  if (
    !useTheme.getState().status.startsWith("Local") &&
    o.format !== "pdf" &&
    (width > 8192 || height > 8192 || width * height > 16e6)
  )
    throw Error(
      "Browser downloads support up to 8,192 px per side and 16 MP. Use the desktop app for larger exports.",
    );
  signal.throwIfAborted();
  const token = await startOutput(
    fileName(name, o.format),
    o.format,
    width,
    height,
    o.quality,
  );
  let pdf: ReturnType<typeof createWorker> | undefined;
  const canvas = document.createElement("canvas");
  let cancellation: Promise<void> | undefined;
  function cancel() {
    cancellation ??= cancelOutput(token).catch(() => {});
  }
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    if (o.format === "pdf") pdf = createWorker(signal);
    let done = 0;
    const total = pages.reduce((sum, p) => sum + p.width * p.height, 0);
    for (const sheet of pages) {
      if (pdf) {
        await pdf.send({ op: "page", sheet, background: o.background });
        const { left, right, top, bottom } = sheet.clip;
        if (left < right && top < bottom)
          for await (const batch of data.wires(
            sheet.clip,
            o.scope === "selection",
            signal,
          )) {
            if (batch.length) await pdf.send({ op: "wires", batch });
          }
      }
      // Images are delivered in raster order. Split a very wide strip into
      // several render targets before sending the rows to the native encoder.
      const cols = pdf ? 1024 : Math.min(4096, sheet.width);
      const rows = pdf
        ? 1024
        : Math.min(1024, Math.floor(1048576 / sheet.width));
      for (let y = 0; y < sheet.height; y += rows) {
        const h = Math.min(rows, sheet.height - y);
        const strip =
          !pdf && cols < sheet.width
            ? new Uint8Array(sheet.width * h * 4)
            : undefined;
        for (let x = 0; x < sheet.width; x += cols) {
          signal.throwIfAborted();
          const tile: Tile = {
            x,
            y,
            width: Math.min(cols, sheet.width - x),
            height: h,
          };
          if (canvas.width !== tile.width) canvas.width = tile.width;
          if (canvas.height !== tile.height) canvas.height = tile.height;
          const ctx = await data.render(canvas, sheet, o, tile, signal, !!pdf);
          signal.throwIfAborted();
          if (pdf) {
            const blob = await new Promise<Blob>((ok, fail) =>
              canvas.toBlob(
                (b) =>
                  b
                    ? ok(b)
                    : fail(Error("Out of memory. Reduce export resolution.")),
                "image/png",
              ),
            );
            const png = await blob.arrayBuffer();
            await pdf.send({ op: "tile", tile, png });
          } else {
            const bytes = new Uint8Array(
              ctx.getImageData(0, 0, tile.width, h).data.buffer,
            );
            if (strip) {
              const stride = tile.width * 4;
              for (let row = 0; row < h; row++)
                strip.set(
                  bytes.subarray(row * stride, (row + 1) * stride),
                  (row * sheet.width + x) * 4,
                );
            } else await writeOutput(token, bytes);
          }
          done += tile.width * h;
          report(Math.floor((95 * done) / total));
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        if (strip) await writeOutput(token, strip);
      }
    }
    if (pdf) {
      const bytes = await pdf.send({ op: "save" });
      if (!bytes?.length) throw Error("Empty PDF. Try again.");
      signal.throwIfAborted();
      await writeOutput(token, bytes);
    }
    signal.throwIfAborted();
    await finishOutput(token);
    report(100);
  } catch (e) {
    cancel();
    await cancellation;
    throw e;
  } finally {
    signal.removeEventListener("abort", cancel);
    canvas.width = canvas.height = 1;
    pdf?.close();
  }
}
