import {
  useState,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { annotationData, type Mark, type Row } from "../native/annotations";
import type { Source } from "../native/preview";
import { paintVector, clearVectors, vectorHit } from "../drawing/vector";
import { newId } from "../data/storage";
import { Book } from "./book";
import { draft, point, type Brush, type Tool } from "./geometry";
import "./AnnotationLayer.css";

export type Overlay = (page: number, rotation: number) => ReactNode;
type Pick = Row & { page: number };
type Options = {
  book: Book;
  brush?: Brush;
  chosen?: Pick;
  select: (item?: Pick) => void;
};
const tools: Record<Tool, string> = {
  select: "Select & move",
  pen: "Pen",
  highlighter: "Highlight",
  rect: "Rectangle",
  ellipse: "Ellipse",
  arrow: "Arrow",
  sticky: "Text",
  erase: "Eraser",
};
const basic: Brush = { tool: "pen", color: "#c4414b", text: "", width: 5 };

export default function AnnotationLayer({
  source,
  workspace,
  children,
}: {
  source: Source;
  workspace: string;
  children: (overlay: Overlay) => ReactNode;
}) {
  const [book] = useState(
    () => new Book(annotationData(workspace, source.asset)),
  );
  useSyncExternalStore(book.subscribe, book.snapshot);
  const [enabled, enable] = useState(false),
    [visible, show] = useState(true),
    [brush, set] = useState(basic),
    [chosen, pick] = useState<Pick>();
  function select(item?: Pick) {
    pick(item);
    if (item)
      set({
        tool: "select",
        text: item.mark.text,
        color: item.mark.vector.color,
        width: item.mark.vector.width,
      });
  }
  function replay(undo: boolean) {
    select();
    void book.commit(undo ? "undo" : "redo");
  }
  useEffect(
    () => () => {
      clearVectors();
    },
    [],
  );
  useEffect(() => {
    if (!enabled) return;
    function key(e: KeyboardEvent) {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.isComposing
      )
        return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.stopPropagation();
        pick(undefined);
        void book.commit(e.shiftKey ? "redo" : "undo");
      }
    }
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [book, enabled]);
  const isText =
    brush.tool === "sticky" || chosen?.mark.vector.kind === "sticky";
  function save(remove: boolean) {
    if (!chosen) return;
    const { page, id, mark } = chosen;
    void book.commit({
      page,
      id,
      before: mark,
      after: remove
        ? null
        : {
            ...mark,
            text: brush.text,
            vector: { ...mark.vector, color: brush.color, width: brush.width },
          },
    });
    select();
  }
  return (
    <>
      <div
        className="viewer-tools markup-tools"
        role="group"
        aria-label="Annotations"
      >
        <button
          aria-pressed={enabled}
          onClick={() => {
            select();
            enable(!enabled);
            show(true);
          }}
        >
          {enabled ? "Done" : "Annotate"}
        </button>
        <button
          aria-pressed={visible}
          onClick={() => {
            show(!visible);
            select();
            enable(false);
          }}
        >
          {visible ? "Hide marks" : "Show marks"}
        </button>
        {enabled && (
          <>
            <select
              aria-label="Annotation tool"
              value={brush.tool}
              onChange={(e) => {
                const tool = e.target.value as Tool;
                select();
                set(
                  tool === "highlighter"
                    ? { ...basic, tool, color: "#ffbc00", width: 26 }
                    : { ...basic, tool },
                );
              }}
            >
              {Object.entries(tools).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
            {brush.tool !== "erase" && (brush.tool !== "select" || chosen) && (
              <>
                <input
                  type="color"
                  aria-label="Annotation color"
                  value={brush.color}
                  onChange={(e) => set({ ...brush, color: e.target.value })}
                />
                <input
                  type="range"
                  min={1}
                  max={48}
                  aria-label="Annotation width"
                  value={brush.width}
                  onChange={(e) => set({ ...brush, width: +e.target.value })}
                />
                {isText && (
                  <input
                    aria-label="Annotation text"
                    placeholder="Enter text, then draw"
                    value={brush.text}
                    maxLength={480}
                    onChange={(e) => set({ ...brush, text: e.target.value })}
                  />
                )}
              </>
            )}
            {chosen && (
              <>
                <button
                  disabled={book.busy || (isText && !brush.text.trim())}
                  onClick={() => save(false)}
                >
                  Apply
                </button>
                <button disabled={book.busy} onClick={() => save(true)}>
                  Delete mark
                </button>
              </>
            )}
            <button
              disabled={book.busy || !book.past.length}
              onClick={() => replay(true)}
            >
              Undo mark
            </button>
            <button
              disabled={book.busy || !book.future.length}
              onClick={() => replay(false)}
            >
              Redo mark
            </button>
          </>
        )}
        {book.error ? (
          <span role="alert">{book.error}</span>
        ) : (
          enabled && (
            <span role="status">
              {book.busy
                ? "Saving…"
                : brush.tool === "sticky" && !brush.text.trim()
                  ? "Enter text first"
                  : book.past.length
                    ? "Saved"
                    : "Original untouched"}
            </span>
          )
        )}
      </div>
      {children(
        (page, rotation) =>
          visible && (
            <Layer
              {...{
                page,
                rotation,
                book,
                select,
                chosen,
                brush: enabled ? brush : undefined,
              }}
            />
          ),
      )}
    </>
  );
}
function Layer({
  page,
  rotation,
  book,
  brush,
  chosen,
  select,
}: Options & { page: number; rotation: number }) {
  const host = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLCanvasElement>(null);
  const painted = useRef<Row[]>([]);

  const rows = book.pages.get(page)?.rows;
  const active = !!brush && !!book.pages.get(page)?.loaded;
  const selected = chosen?.page === page ? chosen.id : "";
  const visible = active || !!rows?.length;
  useEffect(() => {
    const el = surface.current;
    return () => {
      painted.current = [];
      if (el) el.width = el.height = 0;
    };
  }, [visible]);
  useEffect(() => {
    const node = host.current!;
    let release: (() => void) | undefined;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          release ??= book.observe(page);
        } else if (release) {
          release();
          release = undefined;
        }
      }
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      release?.();
    };
  }, [book, page]);
  useEffect(() => {
    const node = host.current!,
      el = surface.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const bounds = node.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const sideways = rotation % 180 !== 0;
      const width = sideways ? bounds.height : bounds.width,
        height = sideways ? bounds.width : bounds.height;
      el.style.width = width + "px";
      el.style.height = height + "px";
      el.style.transform =
        "translate(-50%,-50%) rotate(" + (page ? rotation : 0) + "deg)";
      const ratio = Math.min(
        devicePixelRatio,
        2400 / Math.max(width, height),
        Math.sqrt(1200000 / (width * height)),
      );
      const w = Math.max(1, Math.round(width * ratio)),
        h = Math.max(1, Math.round(height * ratio));
      const prev = painted.current;
      // Ink is appended in order on the common path. Never reuse pixels
      // across edits, reordering, undo, changed size or selection outlines.
      const append =
        !selected &&
        prev.length > 0 &&
        w === el.width &&
        h === el.height &&
        rows?.length === prev.length + 1 &&
        prev.every((p, i) => p === rows[i]);
      if (!append) {
        el.width = w;
        el.height = h;
      }
      painted.current = selected ? [] : (rows ?? []);
      const ctx = el.getContext("2d")!;
      const scale = Math.max(el.width, el.height) / 1000;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      if (rows)
        for (let i = append ? prev.length : 0; i < rows.length; i++) {
          const row = rows[i]!;
          const { rect, vector, text } = row.mark;
          paintVector(ctx, vector, rect, text);
          if (selected === row.id) {
            ctx.strokeStyle = "#118572";
            ctx.lineWidth = 1.5 / scale;
            ctx.setLineDash([5 / scale, 4 / scale]);
            ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
            ctx.setLineDash([]);
          }
        }
    });
    ro.observe(node);
    return () => {
      ro.disconnect();
    };
  }, [page, rotation, rows, active, selected]);
  const cancel = useRef<() => void>(undefined);
  useEffect(
    () => () => cancel.current?.(),
    [page, rotation, active, book, brush?.tool],
  );
  return (
    <div ref={host} className="markup-layer" data-page={page}>
      {visible && (
        <canvas
          ref={surface}
          aria-label={
            page ? "Annotations on page " + page : "Image annotations"
          }
          data-count={rows?.length ?? 0}
          style={{ pointerEvents: active ? "auto" : "none" }}
          onPointerDown={(e) => {
            if (!brush || e.button !== 0 || !rows || cancel.current) return;
            e.stopPropagation();
            e.preventDefault();
            if (book.busy || (brush.tool === "sticky" && !brush.text.trim()))
              return;
            const el: HTMLCanvasElement = e.currentTarget,
              bounds = el.getBoundingClientRect();
            const locate = (ev: PointerEvent) =>
              point(bounds, rotation, ev.clientX, ev.clientY);
            const first = locate(e.nativeEvent),
              unit = 1000 / Math.max(bounds.width, bounds.height);
            const hit =
              brush.tool === "select" || brush.tool === "erase"
                ? [...rows]
                    .reverse()
                    .find((row) =>
                      vectorHit(
                        row.mark.vector,
                        row.mark.rect,
                        first,
                        4 * unit,
                      ),
                    )
                : undefined;
            if (brush.tool === "erase") {
              if (hit)
                void book.commit({
                  page,
                  id: hit.id,
                  before: hit.mark,
                  after: null,
                });
              return;
            }
            if (brush.tool === "select" && !hit) {
              select();
              return;
            }
            const preview = el.cloneNode(false) as HTMLCanvasElement;
            preview.removeAttribute("aria-label");
            preview.setAttribute("aria-hidden", "true");
            preview.style.pointerEvents = "none";
            el.after(preview);
            const ctx = preview.getContext("2d")!;
            const progress = draft(brush, first, hit?.mark);
            let frame = 0,
              mark: Mark;
            function draw() {
              frame = 0;
              ctx.resetTransform();
              ctx.clearRect(0, 0, preview.width, preview.height);
              const scale = Math.max(preview.width, preview.height) / 1000;
              ctx.scale(scale, scale);
              paintVector(ctx, mark.vector, mark.rect, mark.text);
            }
            const id = e.pointerId;
            const abort = new AbortController(),
              opts = { signal: abort.signal };
            function move(event: PointerEvent) {
              if (event.pointerId !== id) return;
              const coalesced = event.getCoalescedEvents?.();
              for (const p of coalesced?.length ? coalesced : [event])
                mark = progress(p, locate(p), 0.4 * unit);
              if (!frame) frame = requestAnimationFrame(draw);
            }
            el.setPointerCapture(id);
            cancel.current = () => {
              cancelAnimationFrame(frame);
              abort.abort();
              preview.width = 0;
              preview.remove();
              cancel.current = undefined;
            };
            el.addEventListener("pointermove", move, opts);
            el.addEventListener(
              "lostpointercapture",
              () => cancel.current?.(),
              opts,
            );
            el.addEventListener(
              "pointerup",
              (event) => {
                if (event.pointerId !== id) return;
                move(event);
                cancel.current?.();
                const end = locate(event);
                if (
                  hit &&
                  Math.hypot(end.x - first.x, end.y - first.y) < 3 * unit
                ) {
                  select({ ...hit, page });
                  return;
                }
                select();
                void book.commit({
                  page,
                  id: hit?.id ?? newId(),
                  before: hit?.mark ?? null,
                  after: mark,
                });
              },
              opts,
            );
            move(e.nativeEvent);
          }}
        />
      )}
    </div>
  );
}
