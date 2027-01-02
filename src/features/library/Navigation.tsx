import { defer } from "../../app/leave";
import { library } from "../../bookmarks/bridge";
import { launch } from "../../assets/bridge";
import { useState } from "react";
import {
  Search,
  PanelsTopLeft,
  Star,
  Clock3,
  House,
  Bookmark,
  Paperclip,
  ChevronsUpDown,
  Plus,
  Settings2,
} from "lucide-react";
import { useTheme } from "../../state/theme";
import type { Place } from "../../data/organization";
import mark from "../../mark.svg?no-inline";
import { useLibrary, usePage, type Section } from "./model";
import { Item, SymbolIcon, Pages } from "./Items";

export const names = {
  home: "Overview",
  favorites: "Favorites",
  recent: "Recent",
  all: "All boards",
  settings: "Settings",
};
function Branches({
  parent,
  open,
  toggle,
}: {
  parent?: string;
  open: string[];
  toggle: (id: string) => void;
}) {
  const { w } = useLibrary();
  const page = usePage({ workspace: w, scope: "branches", parent }, 8);
  return (
    <Pages
      page={page}
      empty={
        parent ? null : <span className="hint">No projects or folders</span>
      }
    >
      {page.rows?.map((n) => {
        const expanded = open.includes(n.id);
        return (
          <Item
            key={n.id}
            n={n}
            tree
            toggle={() => toggle(n.id)}
            expanded={expanded}
          >
            {expanded && (
              <div className="indent">
                <Branches parent={n.id} open={open} toggle={toggle} />
                <Links parent={n.id} />
              </div>
            )}
          </Item>
        );
      })}
    </Pages>
  );
}
function Links({ parent }: { parent?: string }) {
  const { w } = useLibrary();
  const page = usePage(
    { workspace: w, scope: parent ? "children" : "collections", parent },
    8,
  );
  return (
    <Pages
      page={page}
      empty={
        <span className="hint">{parent ? "No boards" : "No collections"}</span>
      }
    >
      {page.rows?.map((n) => (
        <Item key={n.id} n={n} tree />
      ))}
    </Pages>
  );
}
export function Navigation({
  root,
  find,
}: {
  root?: Place;
  find: (kind: "library" | "smart") => void;
}) {
  const { w, route, go, show, drop } = useLibrary();
  const [open, set] = useState<string[]>([]);
  const layout = useTheme((s) => s.prefs.layout);
  const patch = useTheme((s) => s.patch);
  const disabled = useTheme(
    (s) => s.status === "Unavailable" || s.status === "Starting…",
  );
  const preview = useTheme((s) => s.status === "Browser preview");
  function resize(x: number) {
    patch({
      layout: { ...layout, width: Math.round(Math.max(200, Math.min(400, x))) },
    });
  }
  function link(key: Section, Icon: typeof Star) {
    return (
      <button
        data-nav=""
        aria-current={route === key ? "page" : undefined}
        onClick={() => go(key)}
        onPointerUp={(e) => {
          if (key === "home") drop(e);
        }}
      >
        <Icon />
        {names[key]}
      </button>
    );
  }
  return (
    <aside>
      <div className="brand">
        <img width="28" src={mark} alt="" />
        Visual Knowledge Manager
      </div>
      <button
        className="switch"
        aria-haspopup="dialog"
        title={root?.title ?? "Switch or create workspace"}
        disabled={disabled}
        onClick={() => show({ mode: "switch" })}
        onPointerUp={(e) => drop(e)}
      >
        {root && <SymbolIcon n={root} />}
        <span className="label">{root?.title ?? "Workspaces"}</span>
        <ChevronsUpDown />
      </button>
      <nav aria-label="Application">
        {link("home", House)}
        {w && (
          <>
            {!preview && (
              <button
                data-nav=""
                onClick={() => find("library")}
                title="Search library"
              >
                <Search />
                Search
              </button>
            )}
            {link("all", PanelsTopLeft)}
            {link("favorites", Star)}
            {link("recent", Clock3)}
            <button data-nav="" onClick={() => launch("library")}>
              <Paperclip />
              Assets
            </button>
            <button data-nav="" onClick={() => library()}>
              <Bookmark />
              Bookmarks
            </button>
            <button
              data-nav=""
              onClick={() => {
                const show = () =>
                  void import("../../graph/Graph").then((g) =>
                    g.openGraph(
                      w,
                      undefined,
                      route === "settings" ? () => go("home") : undefined,
                    ),
                  );
                if (!defer(show)) show();
              }}
            >
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <path d="M6 16 11 7m2 0 5 9M8 18h8" />
                <circle cx="12" cy="5" r="3" />
                <circle cx="5" cy="18" r="3" />
                <circle cx="19" cy="18" r="3" />
              </svg>
              Knowledge graph
            </button>
            <h3>
              Projects &amp; folders
              <button
                aria-label="New project"
                title="New project"
                onClick={() => show({ mode: "new", kind: "project" })}
              >
                <Plus />
              </button>
            </h3>
            <Branches
              open={open}
              toggle={(id) =>
                set((items) =>
                  items.includes(id)
                    ? items.filter((v) => v !== id)
                    : [...items.slice(-63), id],
                )
              }
            />
            <h3>
              Collections
              <button
                aria-label="New collection"
                title="New collection"
                onClick={() => show({ mode: "new", kind: "collection" })}
              >
                <Plus />
              </button>
            </h3>
            <Links />
            {!preview && (
              <button data-nav="" onClick={() => find("smart")}>
                <Search />
                Smart collections
              </button>
            )}
          </>
        )}
      </nav>
      <footer>
        {preview && <small>Preview · Changes last until reload</small>}
        {link("settings", Settings2)}
      </footer>
      <div
        className="resize"
        role="separator"
        tabIndex={0}
        aria-label="Sidebar width"
        aria-orientation="vertical"
        aria-valuenow={layout.width}
        aria-valuemin={200}
        aria-valuemax={400}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.stopPropagation();
            resize(layout.width + (e.key === "ArrowRight" ? 12 : -12));
          }
        }}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            e.currentTarget.parentElement!.style.width =
              Math.max(200, Math.min(400, e.clientX)) + "px";
        }}
        onPointerUp={(e) => {
          e.currentTarget.parentElement!.style.width = "";
          resize(e.clientX);
        }}
        onPointerCancel={(e) => {
          e.currentTarget.parentElement!.style.width = "";
        }}
      />
    </aside>
  );
}
