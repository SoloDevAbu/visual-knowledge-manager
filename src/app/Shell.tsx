import { Launcher } from "../assets/Launcher";
import { defer } from "./leave";
import { Board } from "./Board";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import {
  Moon,
  Sun,
  ChevronRight,
  PanelLeft,
  Plus,
  CheckCircle2,
} from "lucide-react";
import { Settings } from "../features/settings/Settings";
import { useTheme } from "../state/theme";
import {
  Library,
  message,
  refOf,
  useRead,
  type Route,
  type Panel,
  type Controller,
} from "../features/library/model";
import {
  More,
  Rename,
  StarButton,
  SymbolIcon,
} from "../features/library/Items";
import { Navigation, names } from "../features/library/Navigation";
import { Content } from "../features/library/Content";
import { Panels, DetailsForm } from "../features/library/Panel";
import type { Place } from "../data/organization";

const Exchange = lazy(() => import("../exchange/Exchange"));
const SearchHost = lazy(() => import("../search/SearchHost"));
function Status() {
  const saving = useTheme((s) => s.saving);
  const status = useTheme((s) => s.status);
  return (
    <p className="status" role="status">
      {status.startsWith("Local") && <CheckCircle2 />}
      {saving ? "Saving…" : status}
    </p>
  );
}
function shortcuts(e: KeyboardEvent) {
  if (
    e.target instanceof HTMLInputElement ||
    e.target instanceof HTMLTextAreaElement ||
    e.target instanceof HTMLSelectElement
  )
    return;
  const el = e.target as HTMLElement;
  const area = el.closest("nav,main,dialog");
  if (!area) return;
  const next = e.key === "ArrowDown" || e.key === "ArrowRight";
  if (!next && !["ArrowUp", "ArrowLeft"].includes(e.key)) return;
  if (el.closest(".row") && ["ArrowRight", "ArrowLeft"].includes(e.key)) return;
  const entries = Array.from(
    area.querySelectorAll<HTMLElement>(
      "dialog button:not(:disabled),[data-nav]",
    ),
  );
  const index = entries.indexOf(el);
  if (index >= 0) {
    e.preventDefault();
    entries[index + (next ? 1 : -1)]?.focus();
  }
}

export function Shell() {
  const start = useTheme((s) => s.start);
  useEffect(start, [start]);
  const w = useTheme((s) => s.prefs.workspace) ?? "";
  const board = useTheme((s) => s.prefs.board);
  const layout = useTheme((s) => s.prefs.layout);
  const dark = useTheme((s) => s.prefs.theme === "dark");
  const toggle = useTheme((s) => s.toggle);
  const patch = useTheme((s) => s.patch);
  const mutate = useTheme((s) => s.mutate);
  const status = useTheme((s) => s.status);
  const storageError = useTheme((s) => s.error);
  const [exchange, display] = useState(false),
    [epoch, refresh] = useState(0);
  const [page, set] = useState<Route>("home");
  const [panel, open] = useState<Panel>();
  const [error, fail] = useState("");
  const [search, find] = useState<"library" | "smart">();
  const navigation = useRef(0);
  const drag = useRef<{ n: Place; x: number; y: number; id: number } | null>(
    null,
  );
  const route: Route =
    page === "settings"
      ? page
      : board
        ? { kind: "board", workspace: w, id: board }
        : typeof page === "string" || page.workspace === w
          ? page
          : "home";
  const target =
    typeof route !== "string"
      ? route
      : { kind: "workspace" as const, workspace: w, id: w };
  const path = useRead(w ? target : null);
  const root = path.rows?.[0];
  const current = path.rows?.at(-1);
  const parent =
    current?.kind === "project" || current?.kind === "folder"
      ? current.id
      : current?.parent;
  const settings = route === "settings";
  const ready = status === "Browser preview" || status.startsWith("Local");
  function show(p?: Panel) {
    if (p && defer(() => show(p))) return;
    fail("");
    open(p);
  }
  function go(r: Route) {
    if (defer(() => go(r))) return;
    navigation.current++;
    show();
    if (typeof r === "string") {
      set(r);
      if (r !== "settings" && board) patch({ board: null });
    } else {
      set(r.kind === "board" || r.kind === "workspace" ? "home" : refOf(r));
      patch({
        workspace: r.workspace,
        board: r.kind === "board" ? r.id : null,
      });
    }
  }
  function collapse() {
    patch({ layout: { ...layout, collapsed: !layout.collapsed } });
  }
  function create(folder = false) {
    show({ mode: "new", kind: folder ? "folder" : "board", parent });
  }
  useEffect(() => {
    function key(e: globalThis.KeyboardEvent) {
      if (
        e.defaultPrevented ||
        panel ||
        exchange ||
        e.isComposing ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      )
        return;
      const k = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (
          k === "k" &&
          w &&
          status.startsWith("Local") &&
          !e.altKey &&
          !e.shiftKey &&
          !document.querySelector("dialog[open]")
        ) {
          e.preventDefault();
          find("library");
        }
        if (k === "b") {
          e.preventDefault();
          collapse();
        }
        if (k === "n" && w && ready) {
          e.preventDefault();
          create(e.shiftKey);
        }
      } else if (k === "f2" && current && !settings) {
        e.preventDefault();
        show({ mode: "rename", node: current });
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const change: Controller["change"] = async (n, action) => {
    if (defer(() => void change(n, action))) return;
    const origin = navigation.current;
    try {
      await mutate({ ...refOf(n), expected: n.revision, action });
      if (origin !== navigation.current) return;
      show();
      if (
        action.type === "delete" &&
        n.id === target.id &&
        n.kind === target.kind
      ) {
        if (status === "Browser preview")
          patch(
            n.kind === "workspace"
              ? { workspace: null, board: null }
              : { board: null },
          );
        set("home");
      }
      if (action.type === "duplicate")
        go({ id: action.copy, kind: "board", workspace: w });
    } catch (e) {
      fail(
        action.type === "reorder" && e === "missing"
          ? "Already at the end of this group."
          : message(e),
      );
    }
  };
  const api: Controller = {
    w,
    current,
    route,
    go,
    show,
    panel,
    change,
    drag(e, n) {
      if (e.button === 0 && e.pointerType === "mouse")
        drag.current = { n, x: e.clientX, y: e.clientY, id: e.pointerId };
    },
    drop(e, n) {
      const start = drag.current;
      drag.current = null;
      if (
        !start ||
        start.id !== e.pointerId ||
        Math.hypot(e.clientX - start.x, e.clientY - start.y) < 6
      )
        return;
      const moving = start.n;
      if (moving.workspace !== w || moving.id === n?.id) return;
      e.preventDefault();
      void change(
        moving,
        n?.kind === "collection"
          ? { type: "member", collection: n.id, add: true }
          : { type: "move", parent: n?.id ?? null },
      );
    },
  };
  const title = typeof route === "string" ? names[route] : current?.title;
  const rename = panel?.mode === "rename" && panel.node === current;
  const manage =
    !!current &&
    !settings &&
    (!w || route === "home" || typeof route !== "string");
  return (
    <Library.Provider value={api}>
      <div
        className="shell"
        data-theme={dark ? "dark" : "light"}
        style={{ "--width": layout.width + "px" } as CSSProperties}
        onKeyDown={shortcuts}
        onPointerDownCapture={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
      >
        {!layout.collapsed && <Navigation key={w} root={root} find={find} />}
        <main>
          <header>
            <button aria-label="Toggle sidebar" onClick={collapse}>
              <PanelLeft />
            </button>
            <div className="crumbs">
              {!settings &&
                path.rows?.map((n) => (
                  <button key={n.id} title={n.title} onClick={() => go(n)}>
                    <span className="label">{n.title}</span>
                    {(n !== current || typeof route === "string") && (
                      <ChevronRight />
                    )}
                  </button>
                ))}
              {typeof route === "string" && names[route]}
            </div>
            <Status />
            {ready && (
              <button
                aria-label="Import and export"
                title="Import and export"
                onClick={() => {
                  const start = () => display(true);
                  if (!defer(start)) start();
                }}
              >
                ⇅
              </button>
            )}
            <button
              className="theme"
              aria-label={dark ? "Use light theme" : "Use dark theme"}
              disabled={status === "Starting…"}
              onClick={toggle}
            >
              {dark ? <Sun /> : <Moon />}
            </button>
          </header>
          {(storageError || (error && (!panel || panel.mode === "rename"))) && (
            <div role="alert">
              {storageError || error}
              <button onClick={() => location.reload()}>
                {status === "Unavailable" ? "Retry" : "Reload"}
              </button>
              {error && <button onClick={() => fail("")}>Dismiss</button>}
            </div>
          )}
          {settings ? (
            <div className="body">
              <h1>Settings</h1>
              <Settings />
              <button onClick={() => go("home")}>Back to overview</button>
            </div>
          ) : !ready ? (
            <div className="empty">{status}</div>
          ) : !w ? (
            <div className="welcome">
              <div>
                <span className="emblem">
                  <PanelsMark />
                </span>
                <h1>Your workspace</h1>
                <p>Give your boards, projects and collections a home.</p>
                <DetailsForm kind="workspace" />
                <button onClick={() => show({ mode: "switch" })}>
                  Open an existing workspace
                </button>
              </div>
            </div>
          ) : path.error ? (
            <div role="alert">
              {path.error}
              <button onClick={path.retry}>Retry</button>
              <button
                onClick={() => {
                  patch({ workspace: null, board: null });
                  go("home");
                }}
              >
                Choose workspace
              </button>
            </div>
          ) : !current ? (
            <p className="muted">Loading…</p>
          ) : (
            <div
              className={current.kind === "board" ? "body board-body" : "body"}
              key={typeof route === "string" ? w + route : route.id}
            >
              <div
                className="heading"
                onContextMenu={(e) => {
                  if (manage && !rename) {
                    e.preventDefault();
                    show({
                      mode: "menu",
                      node: current,
                      x: e.clientX,
                      y: e.clientY,
                    });
                  }
                }}
              >
                {typeof route !== "string" && <SymbolIcon n={current} />}
                {rename ? (
                  <Rename n={current} />
                ) : (
                  <h1 title={title}>{title}</h1>
                )}
                {manage && current.kind === "board" && (
                  <StarButton n={current} />
                )}
                {manage && <More n={current} />}
                {current.kind !== "collection" && (
                  <button className="primary" onClick={() => create()}>
                    <Plus />
                    New board
                  </button>
                )}
              </div>
              {current.kind === "board" ? (
                <Board
                  key={current.id + epoch}
                  board={current.id}
                  workspace={w}
                />
              ) : (
                <Content />
              )}
            </div>
          )}
        </main>
        {exchange && (
          <Suspense>
            <Exchange
              close={(changed) => {
                display(false);
                if (changed) refresh((n) => n + 1);
              }}
            />
          </Suspense>
        )}
        {search && (
          <Suspense>
            <SearchHost
              workspace={w}
              smart={search === "smart"}
              close={() => find(undefined)}
              go={go}
            />
          </Suspense>
        )}
        <Launcher key={"files-" + w} workspace={w} />
        {panel && <Panels p={panel} error={error} />}
      </div>
    </Library.Provider>
  );
}
function PanelsMark() {
  return (
    <svg
      viewBox="0 0 100 64"
      width="100"
      height="64"
      fill="var(--paper)"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    >
      <path d="M10 34 50 14 90 34 50 56Z" fill="currentColor" />
      <path d="M10 27 50 7 90 27 50 49Z" />
      <path d="M10 20 50 1 90 20 50 41Z" fill="var(--active)" />
      <path d="M40 20h20M50 14v12" />
    </svg>
  );
}
