import { lazy, Suspense, useRef, useState, useEffect } from "react";
import { active } from "../assets/bridge";
import { useLibrary } from "../features/library/model";
import { useTheme } from "../state/theme";
import { PackagePanel } from "./PackagePanel";
import "./exchange.css";

const BoardExport = lazy(() =>
  import("../exportBoard/BoardExport").then((m) => ({
    default: m.BoardExport,
  })),
);
const Documents = lazy(() =>
  import("../documents/Documents").then((m) => ({ default: m.Documents })),
);
export default function Exchange({
  initial,
  close,
}: {
  initial: string;
  close: (changed: boolean) => void;
}) {
  const { w, current, go } = useLibrary();
  const board = current?.kind === "board" ? current.id : undefined;
  const parent =
    current?.kind === "folder" || current?.kind === "project"
      ? current.id
      : undefined;
  const [selection] = useState(() =>
    active?.data.target.board === board ? (active?.selection?.() ?? []) : [],
  );
  const [tab, set] = useState(initial === "Review" ? "Package" : initial);
  const [running, busy] = useState(false);
  const changed = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  function done() {
    changed.current = true;
  }
  function exit() {
    if (running) return;
    if (changed.current)
      useTheme.setState(({ generation: g }) => ({
        generation: {
          boards: g.boards + 1,
          branches: g.branches + 1,
          collections: g.collections + 1,
          trail: g.trail + 1,
        },
      }));
    close(changed.current);
  }
  const props = { workspace: w, title: current?.title ?? "", selection, busy };
  return (
    <dialog
      className="exchange-dialog"
      ref={dialog}
      aria-label="Import and export"
      onCancel={(e) => {
        e.preventDefault();
        exit();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="exchange-top">
        <h2>Import and export</h2>
        <div role="group" aria-label="Transfer format">
          {[board && "Board", w && "Documents", "Package"].map((t) =>
            t ? (
              <button
                key={t}
                aria-pressed={tab === t}
                disabled={running}
                onClick={() => set(t)}
              >
                {t}
              </button>
            ) : null,
          )}
        </div>
        <button
          aria-label="Close import and export"
          disabled={running}
          onClick={exit}
        >
          ×
        </button>
      </div>
      <div className="exchange-body">
        <Suspense fallback={<p role="status">Preparing tools…</p>}>
          {tab === "Board" && board ? (
            <BoardExport {...props} board={board} />
          ) : tab === "Documents" ? (
            <Documents {...props} board={board} parent={parent} done={done} />
          ) : (
            <PackagePanel
              claim={initial === "Review"}
              workspace={w}
              board={board}
              busy={busy}
              done={done}
              open={(id) => {
                exit();
                go({ workspace: id, id, kind: "workspace" });
              }}
            />
          )}
        </Suspense>
      </div>
    </dialog>
  );
}
