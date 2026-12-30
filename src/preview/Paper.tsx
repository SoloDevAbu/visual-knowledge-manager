import type { Overlay } from "../annotations/AnnotationLayer";
import { localFonts } from "./pdfFonts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  getDocument,
  PDFDataRangeTransport,
  PDFWorker,
  AnnotationMode,
  TextLayer,
  type PDFDocumentProxy,
  type RenderTask,
  type PDFPageProxy,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { Minus, Plus, RotateCw, Search, PanelLeft } from "lucide-react";
import { read, type Source } from "../native/preview";

function missing() {
  return "Could not read this PDF. Check the file, size and access.";
}
export default function Paper({
  source: s,
  overlay,
}: {
  source: Source;
  overlay?: Overlay;
}) {
  const [doc, load] = useState<PDFDocumentProxy>(),
    [message, fail] = useState("");
  useEffect(() => {
    let active = true;
    let dispose = () => {};
    function stop(message?: string) {
      if (!active) return;
      active = false;
      dispose();
      if (message) {
        load(undefined);
        fail(message);
      }
    }
    async function start() {
      const total = s.asset.bytes;
      if (!total || total > 256 * 1024 * 1024) throw Error();
      const chunk = 131072;
      const first = await read(s, 0, Math.min(total, chunk));
      if (!active) return;
      let queue = Promise.resolve();
      const transport = new PDFDataRangeTransport(total, first, true);
      transport.requestDataRange = (begin, end) => {
        queue = queue
          .then(async () => {
            if (!active) return;
            if (begin < 0 || end > total || end - begin > 8 * 1024 * 1024)
              throw Error();
            const bytes = new Uint8Array(end - begin);
            for (let i = begin; i < end && active; i += chunk)
              bytes.set(await read(s, i, Math.min(chunk, end - i)), i - begin);
            if (active) transport.onDataRange(begin, bytes);
          })
          .catch(() => {
            stop(missing());
          });
      };
      const port = new Worker(workerUrl, { type: "module" });
      port.onerror = () => {
        stop("The local PDF worker could not start.");
      };
      dispose = () => port.terminate();
      const worker = PDFWorker.create({ port });
      dispose = () => {
        worker.destroy();
        port.terminate();
      };
      const task = getDocument({
        worker,
        range: transport,
        rangeChunkSize: chunk,
        disableAutoFetch: true,
        disableStream: true,
        ...localFonts,
        useWasm: false,
        enableXfa: false,
        disableWorkerRendering: true,
        maxImageSize: 16000000,
        canvasMaxAreaInBytes: 32000000,
        verbosity: 0,
      });
      dispose = () => {
        void task.destroy().catch(() => {});
        worker.destroy();
        port.terminate();
        TextLayer.cleanup();
      };
      const pdf = await task.promise;
      if (pdf.numPages > 5000) throw Error();
      if (active) load(pdf);
    }
    void start().catch((e) => {
      stop(
        e?.name === "PasswordException"
          ? "Password-protected PDF. Use an unlocked copy to preview."
          : missing(),
      );
    });
    return () => stop();
  }, [s]);
  if (message) return <p role="alert">{message}</p>;
  if (!doc) return <p role="status">Opening PDF…</p>;
  return <Reader doc={doc} overlay={overlay} />;
}

type SheetProps = {
  doc: PDFDocumentProxy;
  n: number;
  rotation: number;
  width: number;
  height: number;
  thumb?: boolean;
  overlay?: Overlay;
};
function Sheet({
  doc,
  n,
  rotation,
  width,
  height,
  thumb,
  overlay,
}: SheetProps) {
  const surface = useRef<HTMLDivElement>(null);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let active = true,
      render: RenderTask | undefined,
      layer: TextLayer | undefined,
      page: PDFPageProxy | undefined;
    const box = surface.current!;
    const canvas = document.createElement("canvas");
    let text: HTMLDivElement | undefined;
    async function paint() {
      page = await doc.getPage(n);
      if (!active) return;
      const angle = (page.rotate + rotation) % 360;
      const base = page.getViewport({ scale: 1, rotation: angle });
      const scale = Math.min(width / base.width, height / base.height);
      const view = page.getViewport({ scale, rotation: angle });
      const ratio = Math.min(
        devicePixelRatio,
        Math.sqrt((thumb ? 50000 : 4000000) / (view.width * view.height)),
        8192 / Math.max(view.width, view.height),
      );
      canvas.width = Math.max(1, Math.floor(view.width * ratio));
      canvas.height = Math.max(1, Math.floor(view.height * ratio));
      box.style.width = view.width + "px";
      box.style.height = view.height + "px";
      box.append(canvas);
      render = page.render({
        canvas,
        viewport: view,
        transform: [ratio, 0, 0, ratio, 0, 0],
        annotationMode: AnnotationMode.DISABLE,
      });
      await render.promise;
      if (!active || thumb) return;
      text = document.createElement("div");
      text.className = "pdf-text";
      text.style.setProperty(
        "--total-scale-factor",
        String(scale * page.userUnit),
      );
      box.append(text);
      layer = new TextLayer({
        container: text,
        textContentSource: page.streamTextContent(),
        viewport: view,
      });
      await layer.render();
    }
    void paint().catch(() => {
      if (active) fail(true);
    });
    return () => {
      active = false;
      render?.cancel();
      layer?.cancel();
      page?.cleanup();
      canvas.width = canvas.height = 0;
      canvas.remove();
      text?.remove();
    };
  }, [doc, n, rotation, width, height, thumb]);
  return (
    <div
      className="pdf-page"
      aria-label={(thumb ? "Thumbnail " : "Page ") + n}
      ref={surface}
    >
      {failed ? "Page unavailable" : overlay?.(n, rotation)}
    </div>
  );
}

function Reader({
  doc,
  overlay,
}: {
  doc: PDFDocumentProxy;
  overlay?: Overlay;
}) {
  const scroller = useRef<HTMLDivElement>(null),
    rail = useRef<HTMLDivElement>(null);
  const [box, resize] = useState({ w: 650, h: 500 }),
    [ratio, aspect] = useState(1.294);
  const [page, turn] = useState(1),
    [top, scroll] = useState(0);
  const [rotation, rotate] = useState(0),
    [zoom, setZoom] = useState<number | "fit" | "width">("fit");
  const [thumbs, toggle] = useState(true),
    [message, status] = useState("");
  const search = useRef({ version: 0 });
  const count = doc.numPages;
  const r = rotation % 180 ? 1 / ratio : ratio;
  const w = Math.max(80, box.w - 44),
    h = Math.max(80, box.h - 32);
  const width = Math.min(
    5000,
    5000 / r,
    typeof zoom === "number"
      ? zoom * w
      : zoom === "width"
        ? w
        : Math.min(w, h / r),
  );
  const height = Math.round(width * r);
  const step = height + 20;
  const current = useRef(1);
  function go(n: number) {
    if (!Number.isFinite(n)) return;
    const at = Math.min(count, Math.max(1, Math.floor(n)));
    scroller.current!.scrollTop = (at - 1) * step;
    turn(at);
    current.current = at;
    if (rail.current) rail.current.scrollTop = (at - 1) * 130;
  }
  useEffect(() => {
    let active = true;
    void doc
      .getPage(1)
      .then((p) => {
        const view = p.getViewport({ scale: 1 });
        if (active)
          aspect(Math.min(6, Math.max(0.2, view.height / view.width)));
      })
      .catch(() => {
        if (active) status(missing());
      });
    const observer = new ResizeObserver(([e]) =>
      resize({ w: e!.contentRect.width, h: e!.contentRect.height }),
    );
    const running = search.current;
    observer.observe(scroller.current!);
    return () => {
      active = false;
      running.version++;
      observer.disconnect();
    };
  }, [doc]);
  useLayoutEffect(() => {
    scroller.current!.scrollTop = (current.current - 1) * step;
  }, [step]);
  async function find(query: string) {
    const term = query.trim().toLowerCase();
    const token = ++search.current.version;
    if (!term) {
      status("");
      return;
    }
    status("Searching…");
    try {
      for (let i = 0; i < count; i++) {
        const n =
          ((page - 1 + i + (message.startsWith("Found") ? 1 : 0)) % count) + 1;
        const p = await doc.getPage(n);
        if (token !== search.current.version) return;
        const text = await p.getTextContent().finally(() => p.cleanup());
        if (token !== search.current.version) return;
        if (
          text.items
            .map((t) => ("str" in t ? t.str : ""))
            .join("")
            .toLowerCase()
            .includes(term)
        ) {
          go(n);
          status("Found on page " + n);
          return;
        }
      }
      status("No matching text");
    } catch {
      if (token === search.current.version) status(missing());
    }
  }
  function pages(start: number, length: number) {
    return Array.from(
      { length: Math.min(count - start + 1, length) },
      (_, i) => start + i,
    );
  }
  function zoomBy(f: number) {
    setZoom(Math.max(0.3, Math.min(4, (width / w) * f)));
  }
  return (
    <>
      <div className="viewer-tools pdf-tools">
        <button
          aria-label="Page thumbnails"
          aria-pressed={thumbs}
          onClick={() => {
            scroll(0);
            toggle(!thumbs);
          }}
        >
          <PanelLeft />
        </button>
        <input
          type="number"
          aria-label="Page number"
          min={1}
          max={count}
          key={page}
          defaultValue={page}
          onKeyDown={(e) => {
            if (e.key === "Enter") go(+e.currentTarget.value);
          }}
          onBlur={(e) => go(+e.target.value)}
        />{" "}
        / {count}
        <button aria-label="Zoom out" onClick={() => zoomBy(0.8)}>
          <Minus />
        </button>
        <button aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
          <Plus />
        </button>
        <button onClick={() => setZoom("width")}>Fit width</button>
        <button onClick={() => setZoom("fit")}>Fit page</button>
        <button
          aria-label="Rotate clockwise"
          onClick={() => rotate((rotation + 90) % 360)}
        >
          <RotateCw />
        </button>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void find(String(new FormData(e.currentTarget).get("query")));
          }}
        >
          <input
            name="query"
            type="search"
            maxLength={200}
            aria-label="Find in PDF"
            placeholder="Find text"
            onChange={() => {
              search.current.version++;
              status("");
            }}
          />
          <button aria-label="Find next">
            <Search />
          </button>
        </form>
        <span role="status">{message}</span>
      </div>
      <div className="pdf-shell">
        {thumbs && (
          <div
            className="pdf-rail"
            ref={rail}
            onScroll={(e) =>
              scroll(Math.floor(e.currentTarget.scrollTop / 130))
            }
          >
            <div style={{ height: 130 * count, position: "relative" }}>
              {pages(Math.max(1, top), Math.ceil(box.h / 130) + 3).map((n) => (
                <button
                  key={n}
                  aria-label={"Go to page " + n}
                  aria-current={n === page}
                  style={{ top: (n - 1) * 130 }}
                  onClick={() => go(n)}
                >
                  <Sheet
                    thumb
                    doc={doc}
                    n={n}
                    width={78}
                    height={96}
                    rotation={rotation}
                  />
                  {n}
                </button>
              ))}
            </div>
          </div>
        )}
        <div
          className="pdf-scroll"
          tabIndex={0}
          ref={scroller}
          onScroll={(e) => {
            const n = Math.min(
              count,
              1 +
                Math.floor(
                  (e.currentTarget.scrollTop + Math.min(step / 2, box.h / 2)) /
                    step,
                ),
            );
            if (current.current !== n) {
              current.current = n;
              turn(n);
              if (rail.current)
                rail.current.scrollTop = Math.max(0, (n - 2) * 130);
            }
          }}
        >
          <div
            style={{
              height: step * count + 12,
              minWidth: width + 24,
              position: "relative",
            }}
          >
            {pages(Math.max(1, page - 1), Math.ceil(box.h / step) + 3).map(
              (n) => (
                <div
                  key={n}
                  className="pdf-slot"
                  style={{ top: (n - 1) * step + 14, height }}
                >
                  <Sheet
                    doc={doc}
                    n={n}
                    rotation={rotation}
                    width={width}
                    height={height}
                    overlay={overlay}
                  />
                </div>
              ),
            )}
          </div>
        </div>
      </div>
    </>
  );
}
