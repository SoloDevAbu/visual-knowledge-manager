import { useEffect, useState, useRef, useReducer } from "react";
import {
  Search,
  SlidersHorizontal,
  Bookmark,
  Tags,
  Folder,
  FolderKanban,
  Files,
  LayoutGrid,
  Layers,
  NotebookText,
  Library,
  Clock3,
  ArrowRight,
  X,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import {
  fresh,
  identity,
  type SearchPort,
  type Catalog,
  type Query,
  type Change,
  type Hit,
  type Page,
} from "./model";
import { Rules } from "./Rules";
import { Organize, SavedViews } from "./Organize";
import "./search.css";

const icons = {
  workspace: Library,
  project: FolderKanban,
  folder: Folder,
  collection: Layers,
  board: LayoutGrid,
  file: Files,
  note: NotebookText,
  bookmark: Bookmark,
};
const tools = [
  ["Filters", SlidersHorizontal],
  ["Tags & fields", Tags],
  ["Saved", Bookmark],
] as const;
function Marked({ text }: { text: string }) {
  return text
    .split("\x01")
    .flatMap((part) => part.split("\x02"))
    .map((s, i) => (i % 2 ? <mark key={i}>{s}</mark> : s));
}
type Props = { port: SearchPort; workspace: string };
export function UniversalSearch(props: Props) {
  const [visible, show] = useState(false);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.shiftKey ||
        e.altKey ||
        !(e.ctrlKey || e.metaKey) ||
        e.key.toLowerCase() !== "k"
      )
        return;
      if (
        e.target instanceof Element &&
        e.target.closest(
          'input,textarea,select,[contenteditable],dialog,[role="textbox"]',
        )
      )
        return;
      e.preventDefault();
      show(true);
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  return (
    <>
      <button className="us-launch" onClick={() => show(true)}>
        <Search size={16} /> Search <kbd>⌘ / Ctrl K</kbd>
      </button>
      {visible && <Panel {...props} close={() => show(false)} />}
    </>
  );
}

export function Panel({
  port,
  workspace,
  close,
  smart,
  diagnostics,
}: Props & {
  close: () => void;
  smart?: boolean;
  diagnostics?: React.ReactNode;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [scope, setScope] = useState(workspace);
  const w = scope || workspace;
  const [query, setQuery] = useState(fresh);
  const [tool, toggle] = useState(smart ? "Saved" : "");
  const [offset, page] = useState(0);
  const [catalogPage, more] = useState(0);
  const [refresh, invalidate] = useReducer((n) => n + 1, 0);
  const [catalog, received] = useState<Catalog>();
  const [matches, found] = useState<Page>();
  const [active, focus] = useState(0);
  const [selected, select] = useState<string[]>([]);
  const [error, fail] = useState("");
  const [opening, setOpening] = useState(false);
  const incomplete = query.rules.some(
    (r) => !r.value.trim() || (r.field === "metadata" && !r.name?.trim()),
  );
  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => port.subscribe(invalidate), [port]);
  useEffect(() => {
    let live = true;
    port
      .catalog(w, catalogPage)
      .then((c) => {
        if (live) received(c);
      })
      .catch(() => {
        if (live) fail("Cannot load the library.");
      });
    return () => {
      live = false;
    };
  }, [port, w, catalogPage, refresh]);
  useEffect(() => {
    if (incomplete) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      port
        .search(scope || null, query, offset, signal)
        .then((result) => {
          if (!signal.aborted) found(result);
        })
        .catch(() => {
          if (!signal.aborted)
            fail("Search failed. Check the conditions and try again.");
        });
    }, 75);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [port, scope, query, offset, refresh, incomplete]);
  useEffect(() => {
    modal.current
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [active, matches]);
  function reset(n = 0) {
    found(undefined);
    focus(0);
    page(n);
    select([]);
    fail("");
  }
  function update(q: Query) {
    reset();
    setQuery(q);
  }
  async function write(change: Change) {
    try {
      await port.change(w, change);
      invalidate();
      fail("");
      return true;
    } catch {
      fail("Could not save. Check for duplicate names or invalid values.");
      return false;
    }
  }
  async function open(hit: Hit) {
    if (opening) return;
    setOpening(true);
    try {
      if (await port.navigate(hit)) {
        if (query.text.trim())
          void port
            .change(w, { op: "recent", term: query.text.trim() })
            .catch(() => {});
        close();
      } else fail("Finish editing before switching locations.");
    } catch {
      fail("Could not open this location. Your search is still here.");
    } finally {
      setOpening(false);
    }
  }
  const hits = matches?.hits ?? [];
  const count = matches?.count ?? 0;
  const tags = catalog?.tags ?? [];
  const picked = hits.filter(
    (h) => selected.includes(identity(h)) && h.workspace === w,
  );
  return (
    <dialog
      className="us"
      ref={modal}
      aria-label="Universal search"
      onCancel={(e) => {
        e.preventDefault();
        if (!opening) close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <Search size={23} />
        <input
          autoFocus
          aria-label="Search library"
          aria-controls="library-results"
          aria-describedby="search-help"
          type="search"
          placeholder={"Search your library or use “exact phrases”"}
          value={query.text}
          maxLength={256}
          onChange={(e) => update({ ...query, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              focus(
                Math.max(
                  0,
                  Math.min(
                    hits.length - 1,
                    active + (e.key === "ArrowDown" ? 1 : -1),
                  ),
                ),
              );
            }
            if (e.key === "Enter" && hits[active]) void open(hits[active]);
          }}
        />
        <button aria-label="Close search" disabled={opening} onClick={close}>
          <kbd>Esc</kbd>
        </button>
      </header>
      <nav>
        <select
          aria-label="Workspace"
          value={scope}
          onChange={(e) => {
            setScope(e.target.value);
            received(undefined);
            more(0);
            update({ ...fresh(), text: query.text });
            toggle("");
          }}
        >
          <option value="">All workspaces</option>
          {catalog?.workspaces.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {scope && (
          <select
            aria-label="Board"
            value={query.board ?? ""}
            onChange={(e) =>
              update({ ...query, board: e.target.value || null })
            }
          >
            <option value="">All boards</option>
            {catalog?.boards.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <span />
        {tools.map(([label, Icon]) => (
          <button
            key={label}
            disabled={!scope && label !== "Filters"}
            aria-pressed={tool === label}
            onClick={() => toggle(tool === label ? "" : label)}
          >
            <Icon size={15} />
            {label}
          </button>
        ))}
      </nav>
      {catalog &&
        (catalogPage > 0 ||
          [tags, catalog.saved, catalog.workspaces, catalog.boards].some(
            (v) => v.length === 40,
          )) && (
          <nav>
            <button
              disabled={!catalogPage}
              onClick={() => more(catalogPage - 40)}
            >
              Previous options
            </button>
            <button
              disabled={
                ![tags, catalog.saved, catalog.workspaces, catalog.boards].some(
                  (v) => v.length === 40,
                )
              }
              onClick={() => more(catalogPage + 40)}
            >
              More options
            </button>
          </nav>
        )}
      {tool === "Filters" && (
        <Rules query={query} tags={tags} update={update} />
      )}
      {tool === "Tags & fields" && (
        <Organize
          tags={tags}
          selected={picked}
          write={write}
          filter={(tag) =>
            update({
              ...query,
              rules: [...query.rules, { field: "tag", value: tag }],
            })
          }
        />
      )}
      {scope && (
        <SavedViews
          key={scope}
          hidden={tool !== "Saved"}
          smart={smart}
          saved={catalog?.saved ?? []}
          query={query}
          load={(v) => update(v.query)}
          write={write}
        />
      )}
      {!query.text && !!catalog?.recent.length && !tool && (
        <nav>
          <Clock3 size={15} />
          {catalog.recent.map((term) => (
            <button key={term} onClick={() => update({ ...query, text: term })}>
              {term}
            </button>
          ))}
          <button onClick={() => void write({ op: "recent", term: null })}>
            Clear history
          </button>
        </nav>
      )}
      <div className="us-count">
        <span aria-live="polite">
          {incomplete
            ? "Complete the conditions"
            : !matches
              ? error
                ? "Search unavailable"
                : "Searching…"
              : (count > 1000 ? "1,000+" : count) +
                " result" +
                (count === 1 ? "" : "s")}
        </span>
        {!!catalog?.pending && (
          <span>Indexing · {catalog.pending} remaining</span>
        )}
        {(query.rules.length > 0 || query.board) && (
          <button onClick={() => update({ ...fresh(), text: query.text })}>
            <X size={14} />
            Reset filters
          </button>
        )}
        {diagnostics}
      </div>
      {error && <p role="alert">{error}</p>}
      <section className="us-results" id="library-results" aria-label="Results">
        {matches && !hits.length && (
          <div className="us-empty">
            <Search size={28} />
            <strong>No matching items</strong>
            <p>Try fewer words or remove a condition.</p>
          </div>
        )}
        {hits.map((hit, i) => {
          const Icon = icons[hit.kind];
          const id = identity(hit);
          return (
            <article key={id} aria-current={active === i}>
              {tool === "Tags & fields" && (
                <input
                  type="checkbox"
                  aria-label={"Select " + hit.title}
                  checked={selected.includes(id)}
                  onChange={(e) =>
                    select(
                      e.target.checked
                        ? [...selected, id]
                        : selected.filter((s) => s !== id),
                    )
                  }
                />
              )}
              <button
                disabled={opening}
                onClick={() => void open(hit)}
                onFocus={() => focus(i)}
              >
                <span className="us-icon" data-kind={hit.kind}>
                  <Icon size={19} />
                </span>
                <span className="us-content">
                  <strong>
                    <Marked text={hit.title} />
                  </strong>
                  <small>{hit.kind}</small>
                  <span>
                    <Marked text={hit.snippet} />
                  </span>
                  <em>
                    {[hit.library, ...hit.location.trail].join("  /  ")}
                    {tags
                      .filter(
                        (t) => hit.workspace === w && hit.tags.includes(t.id),
                      )
                      .map((t) => (
                        <b
                          key={t.id}
                          style={{ borderColor: t.color ?? undefined }}
                        >
                          {t.name}
                        </b>
                      ))}
                  </em>
                </span>
                <ArrowRight size={16} />
              </button>
            </article>
          );
        })}
      </section>
      <footer>
        <span id="search-help">↑ ↓ Navigate · ↵ Open</span>
        <span className="us-announce" aria-live="polite" aria-atomic="true">
          {hits[active] && (
            <>
              {active + 1} of {hits.length},{" "}
              <Marked text={hits[active].title} />
            </>
          )}
        </span>
        <span>
          {count > 0 && [
            offset + 1,
            "–",
            offset + hits.length,
            " of ",
            count > 1000 ? "1,000+" : count,
          ]}
        </span>
        <button
          aria-label="Previous page"
          disabled={!offset}
          onClick={() => reset(offset - 20)}
        >
          <ChevronLeft size={16} />
        </button>
        <button
          aria-label="Next page"
          disabled={offset + 20 >= Math.min(count, 1000)}
          onClick={() => reset(offset + 20)}
        >
          <ChevronRight size={16} />
        </button>
      </footer>
    </dialog>
  );
}
