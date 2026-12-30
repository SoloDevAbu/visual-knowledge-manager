/* global performance, document, requestAnimationFrame */
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import process from "node:process";
import { preview } from "vite";
import { chromium } from "@playwright/test";

let drawingGzip=0, advancedGzip=0,annotationGzip=0;
let graphGzip = 0;
const graphAsset =
  /^(Graph|graphPreview|dialog|WireDialog|paths|layoutWorker|Connections)-[\w-]+\.(js|css)$/;
let bookmarkGzip = 0;
let previewGzip = 0,
  pdfGzip = 0,
  workerGzip = 0;
let filesGzip = 0;
let markdownGzip = 0,
  tableGzip = 0,
  syntaxGzip = 0,
  grammarCount = 0;
let richGzip = 0,
  canvasGzip = 0,
  editingGzip = 0;
const files = readdirSync("dist", { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile())
  .map((f) => {
    const data = readFileSync(f.parentPath + "/" + f.name);
    if (/^(addons|vector)-[\w-]+\.(js|css)$/.test(f.name)) drawingGzip+=gzipSync(data).length;
 if (/^(canvasExtensions|advanced|Organization|arrangeWorker)-[\w-]+\.(js|css)$/.test(f.name))advancedGzip+=gzipSync(data).length;
 if (/^AnnotationLayer-[\w-]+\.(js|css)$/.test(f.name))annotationGzip+=gzipSync(data).length;
    if (graphAsset.test(f.name)) graphGzip += gzipSync(data).length;
    if (/^(Bookmarks|bookPaint)-[\w-]+\.(js|css)$/.test(f.name))
      bookmarkGzip += gzipSync(data).length;
    if (/^(Viewer|Document|papaparse\.min)-[\w-]+\.(js|css)$/.test(f.name))
      previewGzip += gzipSync(data).length;
    if (/^Paper-[\w-]+\.js$/.test(f.name)) pdfGzip += gzipSync(data).length;
    if (/^pdf\.worker\.min-[\w-]+\.mjs$/.test(f.name))
      workerGzip += gzipSync(data).length;
    if (/^(AssetPanel|filePaint)-[\w-]+\.(js|css)$/.test(f.name))
      filesGzip += gzipSync(data).length;
    if (/^markdown-[\w-]+\.js$/.test(f.name))
      markdownGzip += gzipSync(data).length;
    if (/^tables-[\w-]+\.(js|css)$/.test(f.name))
      tableGzip += gzipSync(data).length;
    if (
      /^(syntax|javascript|typescript|python|rust|xml|css|json|sql|bash|java|go)-[\w-]+\.js$/.test(
        f.name,
      )
    ) {
      syntaxGzip += gzipSync(data).length;
      if (!f.name.startsWith("syntax-")) grammarCount++;
    }
    if (/^(RichNote|model)-[\w-]+\.(js|css)$/.test(f.name))
      richGzip += gzipSync(data).length;
    if (/^editing-[\w-]+\.(js|css)$/.test(f.name))
      editingGzip += gzipSync(data).length;
    if (/^(start|renderer|geometry)-[\w-]+\.js$/.test(f.name))
      canvasGzip += gzipSync(data).length;
    return data;
  });
const bytes = files.reduce((sum, f) => sum + f.length, 0);
const gzip = files.reduce((sum, f) => sum + gzipSync(f).length, 0);
const shellGzip =
  gzip -
  graphGzip -drawingGzip-advancedGzip-annotationGzip-
  bookmarkGzip -
  previewGzip -
  pdfGzip -
  workerGzip -
  filesGzip -
  canvasGzip -
  editingGzip -
  richGzip -
  markdownGzip -
  tableGzip -
  syntaxGzip;
if(!drawingGzip||drawingGzip>13*1024||!advancedGzip||advancedGzip>10*1024||!annotationGzip||annotationGzip>5*1024)throw Error(JSON.stringify({drawingGzip,advancedGzip,annotationGzip}))
if (!graphGzip || graphGzip > 14 * 1024)
  throw Error("Graph modules exceed 14 KiB gzip: " + graphGzip);
if (!bookmarkGzip || bookmarkGzip > 8 * 1024)
  throw Error("Bookmark modules exceed 8 KiB gzip: " + bookmarkGzip);
if (
  !filesGzip ||
  filesGzip > 8 * 1024 ||
  !markdownGzip ||
  markdownGzip > 50 * 1024 ||
  !tableGzip ||
  tableGzip > 13 * 1024 ||
  grammarCount !== 11 ||
  syntaxGzip > 32 * 1024
)
  throw Error(
    JSON.stringify({
      filesGzip,
      markdownGzip,
      tableGzip,
      syntaxGzip,
      grammarCount,
    }),
  );
if (
  !previewGzip ||
  previewGzip > 17 * 1024 ||
  !pdfGzip ||
  pdfGzip > 160 * 1024 ||
  !workerGzip ||
  workerGzip > 410 * 1024
)
  throw Error(JSON.stringify({ previewGzip, pdfGzip, workerGzip }));
if (!richGzip || richGzip > 96 * 1024)
  throw Error("Rich editor exceeds 96 KiB gzip: " + richGzip);
if (!canvasGzip || canvasGzip > 8 * 1024)
  throw Error("Expected lazy canvas within 8 KiB gzip: " + canvasGzip);
if (!editingGzip || editingGzip > 12 * 1024)
  throw Error("Lazy editor exceeds 12 KiB gzip: " + editingGzip);
if (shellGzip + canvasGzip > 100 * 1024)
  throw Error(
    "Shell and engine exceed 100 KiB gzip budget: " + (shellGzip + canvasGzip),
  );

const server = await preview({
  preview: { host: "127.0.0.1", port: 4174, strictPort: true },
});
try {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  try {
    const page = await browser.newPage();
    await page.goto("http://127.0.0.1:4174");
    await page
      .getByRole("status")
      .filter({ hasText: "Browser preview" })
      .waitFor();
    if (
      await page.evaluate(() =>
        performance
          .getEntriesByType("resource")
          .some((e) =>
            /assets\/(addons|vector|canvasExtensions|advanced|Organization|arrangeWorker|AnnotationLayer|Graph|graphPreview|dialog|WireDialog|paths|layoutWorker|Connections|geometry|Bookmarks|bookPaint|Viewer|Document|papaparse.min|Paper|pdf.worker.min|model|start|renderer|editing|RichNote|AssetPanel|filePaint|markdown|tables|syntax|javascript|typescript|python|rust|xml|css|json|sql|bash|java|go)-/.test(
              e.name,
            ),
          ),
      )
    )
      throw Error("Canvas loaded on startup");
    const timing = await page.evaluate(async () => {
      const samples = [];
      const start = performance.now();
      for (let i = 0; i < 20; i++) {
        const before = performance.now();
        document.querySelector("header .theme").click();
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
        if (
          document.querySelector(".shell").dataset.theme !==
          (i % 2 ? "light" : "dark")
        )
          throw Error("Theme did not change");
        samples.push(performance.now() - before);
      }
      samples.sort((a, b) => a - b);
      return {
        navigationToStatusObservedMs: start,
        toggleTwoFramesMedianMs: (samples[9] + samples[10]) / 2,
      };
    });
    process.stdout.write(
      JSON.stringify({
        bytes,
        drawingGzip,advancedGzip,annotationGzip,graphGzip,
        bookmarkGzip,
        gzip,
        shellGzip,
        canvasGzip,
        editingGzip,
        previewGzip,
        pdfGzip,
        workerGzip,
        richGzip,
        filesGzip,
        markdownGzip,
        tableGzip,
        syntaxGzip,
        chromium: browser.version(),
        ...timing,
      }) + "\n",
    );
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
