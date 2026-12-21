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
import type { Browse } from "../../data/organization";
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
export function Content() {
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
                aria-label="Grid view"
                aria-pressed={!layout.list}
                onClick={() => view({ list: false })}
              >
                <LayoutGrid />
              </button>
              <button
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
              <Item key={n.id} n={n} />
            ))}
          </div>
        </Pages>
      </section>
    </>
  );
}
