import "./overview.css";
import { useState, useEffect } from "react";
import {
  ArrowDownWideNarrow,
  FolderPlus,
  LayoutGrid,
  List,
  Plus,
  Search,
  PanelsTopLeft,
} from "lucide-react";
import type { Browse, Place } from "../../data/organization";
import type { Layout } from "../../data/contracts";
import { useTheme } from "../../state/theme";
import { useLibrary, usePage } from "./model";
import { Item, Pages } from "./Items";

function BranchList({ parent }: { parent?: string }) {
  const { w, show } = useLibrary();
  const page = usePage({ scope: "branches", workspace: w, parent }, 6);
  return (
    <section>
      <h2>
        {parent ? "Folders" : "Projects & folders"}
        <button onClick={() => show({ mode: "new", kind: "folder", parent })}>
          <FolderPlus />
          New folder
        </button>
        {!parent && (
          <button onClick={() => show({ mode: "new", kind: "project" })}>
            <Plus />
            New project
          </button>
        )}
      </h2>
      <Pages
        page={page}
        empty={
          <p className="empty">
            Create a {parent ? "folder" : "project or folder"} to organize
            related boards.
          </p>
        }
      >
        <div className="branches">
          {page.rows?.map((n) => (
            <Item key={n.id} n={n} />
          ))}
        </div>
      </Pages>
    </section>
  );
}
export default function Content() {
  const { w, route, current, show } = useLibrary();
  const layout = useTheme((s) => s.prefs.layout);
  const patch = useTheme((s) => s.patch);
  const [search, input] = useState("");
  const [filter, apply] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => apply(search.trim()), 140);
    return () => clearTimeout(timer);
  }, [search]);
  const parent = typeof route === "string" ? undefined : route.id;
  const scope: Browse["scope"] =
    route === "all" || route === "recent" || route === "favorites"
      ? route
      : current?.kind === "collection"
        ? "members"
        : "children";
  const page = usePage({
    workspace: w,
    parent,
    scope,
    filter,
    sort: layout.sort,
  });
  function view(p: Partial<Layout>) {
    patch({ layout: { ...layout, ...p } });
  }
  return (
    <>
      {scope === "children" && <BranchList parent={parent} />}
      <section>
        <h2>
          Boards{" "}
          <div className="tools">
            <label className="search">
              <Search />
              <input
                type="search"
                aria-label="Filter boards"
                placeholder="Filter boards…"
                maxLength={64}
                value={search}
                onChange={(e) => input(e.target.value)}
              />
            </label>
            {scope !== "recent" && (
              <label className="sort">
                <ArrowDownWideNarrow />
                <select
                  aria-label="Sort boards"
                  value={layout.sort}
                  onChange={(e) =>
                    view({ sort: e.target.value as Layout["sort"] })
                  }
                >
                  <option value="manual">Manual order</option>
                  <option value="name">Name</option>
                  <option value="modified">Last modified</option>
                  <option value="created">Date created</option>
                </select>
              </label>
            )}
            <div className="view">
              <button
                title="Grid view"
                aria-label="Grid view"
                aria-pressed={!layout.list}
                onClick={() => view({ list: false })}
              >
                <LayoutGrid />
              </button>
              <button
                title="List view"
                aria-label="List view"
                aria-pressed={layout.list}
                onClick={() => view({ list: true })}
              >
                <List />
              </button>
            </div>
          </div>
        </h2>
        <Pages
          page={page}
          empty={
            <div className="empty boards-empty">
              <PanelsTopLeft />
              <b>
                {filter
                  ? "No matching boards"
                  : scope === "favorites"
                    ? "Star a board to keep it here"
                    : scope === "recent"
                      ? "Opened boards will appear here"
                      : scope === "members"
                        ? "Use a board’s menu to add it to this collection"
                        : "No boards yet"}
              </b>
              {!filter && ["children", "all"].includes(scope) && (
                <button
                  onClick={() => show({ mode: "new", kind: "board", parent })}
                >
                  <Plus />
                  Create board
                </button>
              )}
            </div>
          }
        >
          <div className={layout.list ? "list" : "tiles"}>
            {page.rows?.map((n) => (
              <Item
                cover={layout.list ? null : <Cover n={n} />}
                key={n.id}
                n={n}
              />
            ))}
          </div>
        </Pages>
      </section>
    </>
  );
}
// Vector covers identify the board's chosen color without loading placements.
function Cover({ n }: { n: Place }) {
  const variant = parseInt(n.id.slice(-4), 16) % 6;
  return (
    <svg
      className="cover"
      viewBox="0 0 320 106"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <rect width="320" height="106" fill="currentColor" opacity=".16" />
      <g transform={variant % 2 ? "translate(320) scale(-1 1)" : undefined}>
        <circle cx="242" cy="39" r="19" fill="var(--paper)" opacity=".88" />
        {variant % 3 === 0 ? (
          <>
            <path
              d="M0 54L55 21 102 52 134 37 252 106H0"
              fill="currentColor"
              opacity=".25"
            />
            <path
              d="M0 95L110 68 160 83 267 48 320 62V106H0"
              fill="currentColor"
              opacity=".42"
            />
            <path
              d="M0 72Q146 129 320 67V106H0"
              fill="currentColor"
              opacity=".78"
            />
          </>
        ) : variant % 3 === 1 ? (
          <>
            <circle cx="75" cy="117" r="91" fill="currentColor" opacity=".28" />
            <circle
              cx="203"
              cy="130"
              r="73"
              fill="currentColor"
              opacity=".45"
            />
            <path
              d="M0 85Q64 44 160 86T320 61V106H0"
              fill="currentColor"
              opacity=".66"
            />
          </>
        ) : (
          <>
            {[0, 1, 2, 3, 4].map((i) => (
              <path
                key={i}
                d="M-5 16 Q58 90 142 45T330 64 V160H-5"
                fill="currentColor"
                opacity=".23"
                transform={"translate(0 " + i * 16 + ")"}
              />
            ))}
          </>
        )}
      </g>
    </svg>
  );
}
