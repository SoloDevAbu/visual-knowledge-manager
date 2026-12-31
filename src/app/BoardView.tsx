import "./board.css";
import { useEffect, useRef, useState } from "react";
import { Grid2X2, Minus, Plus, Scan, LocateFixed } from "lucide-react";
import type { mount } from "../canvas/engine";
import { storageMessage } from "../data/storage";
import { useTheme } from "../state/theme";
import type { BoardRef } from "../data/contracts";

export function Board({ board, workspace }: BoardRef) {
  const root = useRef<HTMLDivElement>(null);
  const engine = useRef<ReturnType<typeof mount> | null>(null);
  const [tools, setTools] = useState<React.ReactNode>();
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    function failure(e: unknown) {
      if (live) setError(storageMessage(e));
      else if (e !== "missing")
        useTheme.setState({
          error: "Canvas save failed. " + storageMessage(e),
        });
    }
    async function start() {
      const [{ mount, boardData }, { attach }] = await Promise.all([
        import("../canvas/start"),
        import("../canvas/editing"),
      ]);
      if (!live) return;
      const data = boardData(
        { workspace, board },
        useTheme.getState().status.startsWith("Local"),
      );
      const camera = { ...(await data.read()) };
      if (!camera.revision)
        camera.grid =
          useTheme.getState().prefs.layout.appearance?.grid ?? camera.grid;
      if (!live) return;
      engine.current = mount(
        root.current!,
        data,
        camera,
        useTheme.getState().prefs.theme === "dark",
        failure,
        (host) =>
          attach({
            ...host,
            noteColor: useTheme.getState().prefs.layout.appearance?.card ?? 4,
          }),
        setTools,
      );
      setReady(true);
    }
    void start().catch((e) => {
      if (live) failure(e);
    });
    const unsubscribe = useTheme.subscribe((s, prev) => {
      if (s.prefs.theme !== prev.prefs.theme)
        engine.current?.theme(s.prefs.theme === "dark");
    });
    return () => {
      live = false;
      unsubscribe();
      engine.current?.dispose();
      engine.current = null;
    };
  }, [workspace, board, retry]);
  return (
    <div
      className="board-area"
      ref={root}
      aria-label="Board workspace"
      role="region"
    >
      <div
        className="surface"
        tabIndex={0}
        role="application"
        aria-label="Board canvas"
        aria-description="Double click to add a note. Space and drag to pan. Arrow keys move, plus and minus zoom, F fits content, 0 resets and G toggles the grid."
      >
        <div className="drawing" aria-hidden="true" />
      </div>
      {ready && tools}
      {!ready && !error && <span className="canvas-note">Opening canvas…</span>}
      <span className="density" hidden>
        Dense view · Zoom in for more detail
      </span>
      {error && (
        <div role="alert">
          Canvas update failed. {error}
          <button
            onClick={() => {
              setReady(false);
              setError("");
              setRetry((v) => v + 1);
            }}
          >
            Reload view
          </button>
        </div>
      )}
      <fieldset
        className="controls"
        aria-label="Canvas navigation"
        disabled={!ready}
      >
        <button data-action="grid" title="Show grid (G)" aria-label="Show grid">
          <Grid2X2 />
        </button>
        <button data-action="out" title="Zoom out (−)" aria-label="Zoom out">
          <Minus />
        </button>
        <span className="percentage">100%</span>
        <button data-action="in" title="Zoom in (+)" aria-label="Zoom in">
          <Plus />
        </button>
        <button
          data-action="fit"
          title="Fit to content (F)"
          aria-label="Fit to content"
        >
          <Scan />
        </button>
        <button
          data-action="reset"
          title="Reset view (0)"
          aria-label="Reset view"
        >
          <LocateFixed />
        </button>
      </fieldset>
    </div>
  );
}
