import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import type { Rect, Shape } from "../canvas/geometry";
import { storageMessage } from "../data/storage";
import { useTheme } from "../state/theme";
import { encode } from "./encode";
import { source, type Source } from "./render";
import {
  defaults,
  plan,
  type SceneInfo,
  type Sheet,
  type Options,
} from "./plan";
import "./boardExport.css";

type Props = {
  workspace: string;
  board: string;
  title: string;
  selection: Shape[];
  busy?: (value: boolean) => void;
};
function message(e: unknown) {
  if (e === "disk" || e === "permission")
    return "Choose a writable destination with enough free space.";
  if (e === "conflict")
    return "The file already exists or the board changed. Choose a new filename or reopen export.";
  return e instanceof Error ? e.message : storageMessage(e);
}
export function BoardExport(props: Props) {
  const [failed, fail] = useState("");
  const [info, ready] = useState<SceneInfo>();
  const [retry, refresh] = useState(0);
  const { workspace, board, selection } = props;
  const data = useMemo(
    () => source({ workspace, board }, selection),
    [workspace, board, selection],
  );
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void data
      .inspect(signal)
      .then((s) => {
        if (!signal.aborted) ready(s);
      })
      .catch((e) => {
        if (!signal.aborted) fail(message(e));
      });
    return () => controller.abort();
  }, [data, retry]);
  if (failed)
    return (
      <div role="alert">
        {failed}
        <button
          onClick={() => {
            fail("");
            refresh(retry + 1);
          }}
        >
          Retry
        </button>
      </div>
    );
  if (!info) return <p role="status">Reading board bounds…</p>;
  return <Panel {...props} data={data} info={info} />;
}
function Panel({
  title,
  busy,
  data,
  info,
}: Props & { data: Source; info: SceneInfo }) {
  const [o, change] = useState(() =>
    defaults(info, useTheme.getState().prefs.theme === "dark"),
  );
  const [page, flip] = useState(0);
  const [drawing, draw] = useState(false);
  const [status, report] = useState("");
  const [error, fail] = useState("");
  const [progress, update] = useState<number>();
  const [rendered, load] = useState<Sheet>();
  const ref = useRef<HTMLCanvasElement>(null);
  const action = useRef<AbortController | null>(null);
  const pos = useRef<{ x: number; y: number } | undefined>(undefined);
  const [box, resize] = useState<Rect>();
  const result = useMemo(() => {
    try {
      return { pages: plan(info, o) };
    } catch (e) {
      return { error: message(e) };
    }
  }, [o, info]);
  const pages = result.pages;
  const sheet = useMemo<Sheet | undefined>(
    () =>
      drawing
        ? {
            width: info.board.right - info.board.left,
            height: info.board.bottom - info.board.top,
            zoom: 1,
            x: info.board.left,
            y: info.board.top,
            clip: info.board,
          }
        : pages?.[page],
    [drawing, info, pages, page],
  );
  const running = progress !== undefined,
    loading = !sheet || rendered !== sheet;
  useEffect(() => () => action.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      const canvas = ref.current;
      if (!canvas || !sheet) return;
      const { width, height } = sheet,
        ratio = Math.min(980 / width, 640 / height);
      const scratch = document.createElement("canvas");
      scratch.width = Math.max(1, Math.round(width * ratio));
      scratch.height = Math.max(1, Math.round(height * ratio));
      void data
        .render(scratch, sheet, o, { width, height, x: 0, y: 0 }, signal)
        .then(() => {
          if (signal.aborted) return;
          canvas.width = scratch.width;
          canvas.height = scratch.height;
          canvas.getContext("2d")!.drawImage(scratch, 0, 0);
          load(sheet);
        })
        .catch((e) => {
          if (!signal.aborted) {
            canvas.width = 1;
            canvas.height = 1;
            fail(message(e));
          }
        })
        .finally(() => (scratch.width = 1));
    }, 100);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [sheet, data, o]);
  function patch(update: Partial<Options>) {
    change({ ...o, ...update });
    flip(0);
    report("");
    fail("");
    if (update.scope) draw(update.scope === "region");
  }
  function point(e: PointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
    };
  }
  function drag(e: PointerEvent<HTMLCanvasElement>) {
    if (!pos.current) return;
    const a = pos.current,
      b = point(e);
    return {
      left: Math.min(a.x, b.x),
      top: Math.min(a.y, b.y),
      right: Math.max(a.x, b.x),
      bottom: Math.max(a.y, b.y),
    };
  }
  function choose(e: PointerEvent<HTMLCanvasElement>) {
    const d = drag(e);
    pos.current = undefined;
    resize(undefined);
    if (!d || d.right === d.left || d.top === d.bottom) return;
    const r = info.board,
      w = r.right - r.left,
      h = r.bottom - r.top;
    patch({
      region: {
        left: r.left + d.left * w,
        right: r.left + d.right * w,
        top: r.top + d.top * h,
        bottom: r.top + d.bottom * h,
      },
    });
    draw(false);
  }
  async function start() {
    if (!pages || running || action.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    action.current = controller;
    busy?.(true);
    report("");
    fail("");
    update(0);
    try {
      await encode(data, pages, o, title, signal, update);
      report("Export complete.");
    } catch (e) {
      if (signal.aborted || e === "cancelled") report("Export cancelled.");
      else fail(message(e));
    } finally {
      action.current = null;
      busy?.(false);
      update(undefined);
    }
  }
  const pdf = o.format === "pdf",
    presentation = o.scope === "presentation";
  const current = pages?.[page];
  return (
    <div className="board-export">
      <div className="be-preview">
        <div className="be-paper">
          <div className="be-layer" hidden={!sheet || loading}>
            <canvas
              ref={ref}
              aria-label="Board export preview"
              className={drawing ? "be-crop" : ""}
              onPointerDown={(e) => {
                if (drawing && e.button === 0) {
                  pos.current = point(e);
                  e.currentTarget.setPointerCapture(e.pointerId);
                }
              }}
              onPointerMove={(e) => {
                if (pos.current) resize(drag(e));
              }}
              onPointerCancel={() => {
                pos.current = undefined;
                resize(undefined);
              }}
              onPointerUp={choose}
            />
            {box && (
              <div
                className="be-region"
                style={{
                  left: box.left * 100 + "%",
                  top: box.top * 100 + "%",
                  width: (box.right - box.left) * 100 + "%",
                  height: (box.bottom - box.top) * 100 + "%",
                }}
              />
            )}
          </div>
          {sheet &&
            loading &&
            (error ? (
              <button onClick={() => patch({})}>Retry preview</button>
            ) : (
              <small>Preparing preview…</small>
            ))}
          {!sheet && <small>Adjust export settings to preview.</small>}
        </div>
        <div className="be-caption">
          {drawing
            ? "Drag a rectangle on the board"
            : current && (
                <>
                  <span>
                    {current.width.toLocaleString()} ×{" "}
                    {current.height.toLocaleString()} px
                    {pdf ? " · " + Math.round(96 * o.scale) + " dpi" : ""}
                  </span>
                  {pages && pages.length > 1 && (
                    <>
                      <button
                        aria-label="Previous export page"
                        disabled={!page || running}
                        onClick={() => flip(page - 1)}
                      >
                        ‹
                      </button>{" "}
                      {page + 1} / {pages.length}{" "}
                      <button
                        aria-label="Next export page"
                        disabled={running || page >= pages.length - 1}
                        onClick={() => flip(page + 1)}
                      >
                        ›
                      </button>
                    </>
                  )}
                </>
              )}
        </div>
      </div>
      <fieldset className="be-options" disabled={running}>
        <legend>Export board</legend>
        <label className="be-wide">
          Format
          <select
            value={o.format}
            onChange={(e) =>
              patch({
                format: e.target.value as Options["format"],
                ...(presentation && e.target.value !== "pdf"
                  ? { scope: "board" }
                  : {}),
              })
            }
          >
            <option value="png">PNG</option>
            <option value="jpeg">JPEG</option>
            <option value="pdf">PDF</option>
          </select>
        </label>
        <label className="be-wide">
          Area
          <select
            value={o.scope}
            onChange={(e) =>
              patch({
                scope: e.target.value as Options["scope"],
                ...(e.target.value === "presentation" ? { format: "pdf" } : {}),
              })
            }
          >
            <option value="board">Entire board</option>
            <option value="selection" disabled={!info.selected}>
              Selected elements
            </option>
            <option value="region">Rectangle</option>
            <option value="frame" disabled={!info.frames.length}>
              Single frame
            </option>
            <option value="presentation" disabled={!info.frames.length}>
              Presentation frames · PDF
            </option>
          </select>
        </label>
        {o.scope === "frame" && (
          <label className="be-wide">
            Frame
            <select
              value={o.frame}
              onChange={(e) => patch({ frame: e.target.value })}
            >
              {info.frames.map((f, i) => (
                <option key={f.id} value={f.id}>
                  {i + 1}. {f.card?.title}
                </option>
              ))}
            </select>
          </label>
        )}
        {o.scope === "region" && (
          <>
            {(["left", "top", "right", "bottom"] as const).map((k) => (
              <label key={k}>
                {k}
                <input
                  type="number"
                  value={o.region[k]}
                  step="any"
                  onChange={(e) =>
                    patch({
                      region: { ...o.region, [k]: Number(e.target.value) },
                    })
                  }
                />
              </label>
            ))}
            <button
              type="button"
              className="be-wide"
              onClick={() => draw(!drawing)}
            >
              {drawing ? "Preview rectangle" : "Redraw rectangle"}
            </button>
          </>
        )}
        {pdf && (
          <>
            <label>
              Page size
              <select
                value={o.paper}
                onChange={(e) =>
                  patch({ paper: e.target.value as Options["paper"] })
                }
              >
                {["A4", "A3", "Letter"].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            <label>
              Orientation
              <select
                value={o.landscape ? "landscape" : "portrait"}
                onChange={(e) =>
                  patch({ landscape: e.target.value === "landscape" })
                }
              >
                <option value="landscape">Landscape</option>
                <option value="portrait">Portrait</option>
              </select>
            </label>
            <label>
              Margin (pt)
              <input
                type="number"
                value={o.margin}
                min={0}
                max={144}
                onChange={(e) => patch({ margin: Number(e.target.value) })}
              />
            </label>
            {!presentation && (
              <label>
                Page layout
                <select
                  value={o.poster ? "poster" : "fit"}
                  onChange={(e) =>
                    patch({ poster: e.target.value === "poster" })
                  }
                >
                  <option value="fit">Fit page</option>
                  <option value="poster">Tile pages</option>
                </select>
              </label>
            )}
          </>
        )}
        <label>
          {pdf ? "Resolution" : "Scale"}
          <select
            value={o.scale}
            onChange={(e) => patch({ scale: Number(e.target.value) })}
          >
            {[0.1, 0.25, 0.5, 1, 1.5, 2, 3, 4, 8].map((n) => (
              <option value={n} key={n}>
                {pdf ? Math.round(96 * n) + " dpi" : n + "×"}
              </option>
            ))}
          </select>
        </label>
        <label>
          Padding (px)
          <input
            type="number"
            min={0}
            max={1024}
            value={o.padding}
            onChange={(e) => patch({ padding: Number(e.target.value) })}
          />
        </label>
        {o.format === "jpeg" && (
          <label className="be-wide">
            Quality · {o.quality}%
            <input
              type="range"
              min={1}
              max={100}
              value={o.quality}
              onChange={(e) => patch({ quality: Number(e.target.value) })}
            />
          </label>
        )}
        <label>
          Background
          <input
            type="color"
            value={o.background}
            disabled={o.transparent && o.format === "png"}
            onChange={(e) => patch({ background: e.target.value })}
          />
        </label>
        <label>
          Card theme
          <select
            value={o.dark ? "dark" : "light"}
            onChange={(e) => patch({ dark: e.target.value === "dark" })}
          >
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        <label className="be-check">
          <input
            type="checkbox"
            checked={o.grid}
            onChange={(e) => patch({ grid: e.target.checked })}
          />{" "}
          Dot grid
        </label>
        {o.format === "png" && (
          <label className="be-check">
            <input
              type="checkbox"
              checked={o.transparent}
              onChange={(e) => patch({ transparent: e.target.checked })}
            />{" "}
            Transparent
          </label>
        )}
      </fieldset>
      <div className="be-footer">
        {result.error || error ? (
          <span role="alert">{result.error || error}</span>
        ) : (
          <span role="status">
            {running ? (
              <>
                <progress value={progress} max={100} /> {progress}%
              </>
            ) : (
              status || "Includes visible card previews and connections."
            )}
          </span>
        )}
        {running ? (
          <button onClick={() => action.current?.abort()}>Cancel export</button>
        ) : (
          <button
            className="primary"
            disabled={!pages || drawing || loading}
            onClick={() => void start()}
          >
            Export {o.format.toUpperCase()}
          </button>
        )}
      </div>
    </div>
  );
}
