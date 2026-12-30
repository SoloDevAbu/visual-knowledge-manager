import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Maximize,
  Minimize,
  X,
  Info,
  Expand,
  Shrink,
} from "lucide-react";
import type { FileBadge } from "../native/files";
import { begin, open, type Source, type Ticket } from "../native/preview";
import { active } from "../assets/bridge";
import { refresh, size } from "../assets/filePaint";
import { Photo } from "./Photo";
import { Player } from "./Player";
import { advancedEnabled } from "../native/advanced";
import type { Overlay } from "../annotations/AnnotationLayer";
import "./viewer.css";
const AnnotationLayer = lazy(() => import("../annotations/AnnotationLayer"));
const Paper = lazy(() => import("./Paper"));
const Document = lazy(() => import("./Document"));
const loading = <p role="status">Preparing preview…</p>;

function content(s: Source, workspace: string) {
  if (/\.svgz?$/i.test(s.asset.name))
    return (
      <p role="status">
        SVG previews are disabled. Use a raster image instead.
      </p>
    );
  if (/^(video|audio)\//.test(s.mime)) return <Player source={s} />;
  if (s.image || s.mime === "application/pdf") {
    const media = (overlay?: Overlay) =>
      s.image ? (
        <Photo source={s} overlay={overlay} />
      ) : (
        <Paper source={s} overlay={overlay} />
      );
    return advancedEnabled ? (
      <AnnotationLayer workspace={workspace} source={s}>
        {media}
      </AnnotationLayer>
    ) : (
      media()
    );
  }

  if (
    s.mime === "text/plain" ||
    /\.(txt|csv|tsv|md|markdown|json|tsx?|jsx?|py|java|rs|go|css|sql|sh|c|h|cpp|html|xml)$/i.test(
      s.asset.name,
    )
  )
    return <Document source={s} />;
  return (
    <p role="status">
      Preview unavailable for this format. The file remains in Assets.
    </p>
  );
}
export default function Viewer({
  start,
  workspace,
  close,
}: {
  start: FileBadge;
  workspace: string;
  close: (id?: string) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [current, set] = useState(start),
    [expanded, expand] = useState(false),
    [full, fullscreen] = useState(false);
  const [ticket, ready] = useState<Ticket>(),
    [source, load] = useState<Source>(),
    [error, fail] = useState("");
  function go(next?: FileBadge | null) {
    if (!next) return;
    load(undefined);
    ready(undefined);
    fail("");
    set(next);
  }
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    modal.focus();
    const change = () =>
      fullscreen(document.fullscreenElement === panel.current);
    document.addEventListener("fullscreenchange", change);
    return () => {
      document.removeEventListener("fullscreenchange", change);
      modal.close();
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    window.addEventListener("pagehide", () => controller.abort(), { signal });
    function update(status: FileBadge["status"]) {
      refresh({ ...current, status });
      active?.schedule();
    }
    void begin(workspace, current, signal)
      .then((t) => {
        signal.throwIfAborted();
        ready(t);
        return open(t, signal);
      })
      .then((s) => {
        if (!signal.aborted) {
          update("available");
          load(s);
        }
      })
      .catch((e) => {
        if (signal.aborted) return;
        if (e === "missing" || e === "damaged" || e === "permission")
          update(
            e === "missing"
              ? "missing"
              : e === "damaged"
                ? "changed"
                : "denied",
          );
        fail(
          e === "invalid"
            ? "This file is damaged or exceeds the safe preview limits."
            : e === "conflict" || e === "damaged"
              ? "The file changed. Check its identity in file details."
              : "File unavailable. Check access or relink it in file details.",
        );
      });
    return () => controller.abort();
  }, [current, workspace]);
  const [prev, next] = ticket?.adjacent ?? [];
  const asset = ticket?.asset;
  function toggle() {
    if (full) void document.exitFullscreen();
    else if (document.fullscreenEnabled)
      void panel.current?.requestFullscreen().catch(() => expand(true));
    else expand(!expanded);
  }
  return (
    <dialog
      className="viewer"
      ref={dialog}
      aria-label="File preview"
      data-wide={expanded || full}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
          const search = dialog.current?.querySelector<HTMLInputElement>(
            'input[type="search"]',
          );
          if (search) {
            e.preventDefault();
            search.focus();
            search.select();
          }
        }
        if (
          e.target instanceof HTMLTextAreaElement ||
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLSelectElement ||
          e.ctrlKey ||
          e.metaKey ||
          e.altKey
        )
          return;
        if (e.key === "ArrowLeft") go(prev);
        if (e.key === "ArrowRight") go(next);
        if (e.key === "f") toggle();
        if (e.key === " " && !(e.target instanceof HTMLButtonElement)) {
          e.preventDefault();
          const play =
            dialog.current?.querySelector<HTMLButtonElement>("[data-play]");
          if (play) play.click();
          else close();
        }
      }}
    >
      <div className="viewer-panel" ref={panel}>
        <div className="viewer-bar">
          <button
            aria-label="Previous asset"
            title="Previous asset (←)"
            disabled={!prev}
            onClick={() => go(prev)}
          >
            <ChevronLeft />
          </button>
          <button
            aria-label="Next asset"
            title="Next asset (→)"
            disabled={!next}
            onClick={() => go(next)}
          >
            <ChevronRight />
          </button>
          <div className="viewer-title">
            <strong>{asset?.name ?? "Preview"}</strong>
            {asset && (
              <small>
                {source?.mime ?? asset.media} · {size(asset.bytes)} ·{" "}
                {asset.linked ? "Linked" : "Managed"}
              </small>
            )}
          </div>
          <button
            aria-label="File details"
            title="Details and management"
            onClick={() => close(current.id)}
          >
            <Info />
          </button>
          <button
            disabled={full}
            aria-label={expanded ? "Restore window" : "Expand preview"}
            onClick={() => expand(!expanded)}
          >
            {expanded ? <Shrink /> : <Expand />}
          </button>
          <button
            title="Fullscreen (F)"
            aria-label={full ? "Exit fullscreen" : "Fullscreen"}
            onClick={toggle}
          >
            {full ? <Minimize /> : <Maximize />}
          </button>
          <button
            aria-label="Close preview"
            title="Close (Esc)"
            onClick={() => close()}
          >
            <X />
          </button>
        </div>
        <div className="viewer-body" key={current.id}>
          <Suspense fallback={loading}>
            {error ? (
              <p role="alert">{error}</p>
            ) : source ? (
              content(source, workspace)
            ) : (
              loading
            )}
          </Suspense>
        </div>
      </div>
    </dialog>
  );
}
