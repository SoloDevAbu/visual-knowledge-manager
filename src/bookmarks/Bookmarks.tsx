import { useEffect, useRef, useState } from "react";
import {
  Bookmark,
  Grid2X2,
  List,
  Star,
  Search,
  Globe,
  ArrowUpRight,
  Copy,
  RefreshCw,
  Plus,
  X,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { active } from "../assets/bridge";
import { links, type Entry, type Cursor, type Form } from "../native/bookmarks";
import { newId, storageMessage } from "../data/storage";
import { invalidate, tile } from "./bookPaint";
import { externalCopy, type Intent } from "./bridge";
import "./bookmarks.css";

const pending = new Set<string>();
const errors = new Map<string, string>();
function ref(b: Entry) {
  return { id: b.id, revision: b.revision };
}
function message(e: unknown) {
  if (e instanceof Error) return e.message;
  if (e === "desktop") return "Open the desktop app to manage local bookmarks.";
  if (e === "invalid")
    return "Use a valid HTTP or HTTPS address without credentials. Check the length of your text.";
  if (e === "referenced") return "Remove all placements from boards first.";
  return storageMessage(e);
}
function refresh(w: string, b: Entry, automatic: boolean) {
  if (pending.has(b.id)) return;
  pending.add(b.id);
  errors.delete(b.id);
  const notify = (entry?: Entry) =>
    window.dispatchEvent(
      new CustomEvent("bookmark-progress", { detail: { id: b.id, entry } }),
    );
  notify();
  void links(w)("refresh", { ...ref(b), automatic })
    .then((entry) => {
      pending.delete(b.id);
      invalidate(w, entry);
      notify(entry);
    })
    .catch((e) => {
      pending.delete(b.id);
      if (errors.size > 64) errors.clear();
      errors.set(b.id, e === "cancelled" ? "Refresh cancelled" : message(e));
      notify();
    });
}
function Picture({
  entry: b,
  w,
  icon = false,
}: {
  entry: Entry;
  w: string;
  icon?: boolean;
}) {
  const node = useRef<HTMLSpanElement>(null);
  const key = icon ? b.icon : b.image;
  useEffect(() => {
    const el = node.current!;
    if (!key) return;
    let live = true;
    const observer = new IntersectionObserver((rows) => {
      if (!rows[0]?.isIntersecting) return;
      observer.disconnect();
      const t = tile(w, b.id, key, icon);
      if (t)
        void t.ready.then(() => {
          if (!live || !t.canvas) return;
          const c = t.canvas.cloneNode() as HTMLCanvasElement;
          c.getContext("2d")?.drawImage(t.canvas, 0, 0);
          el.append(c);
        });
    });
    observer.observe(el);
    return () => {
      live = false;
      observer.disconnect();
      el.querySelector("canvas")?.remove();
    };
  }, [key, w, b.id, icon]);
  return (
    <span ref={node} className={icon ? "link-icon" : "link-image"}>
      <Globe />
    </span>
  );
}
function privacyText() {
  return "Off by default. When enabled, saving a new URL contacts that site, redirects and preview hosts. They can see your IP and requested paths, including query parameters. Manual refresh contacts them once. Opening a board never fetches metadata.";
}
export default function Bookmarks({
  workspace: w,
  intent,
  close,
}: {
  workspace: string;
  intent: Intent;
  close: () => void;
}) {
  const call = links(w);
  const [mode, show] = useState(
    intent.privacy
      ? "privacy"
      : intent.id
        ? "detail"
        : intent.point
          ? "new"
          : "list",
  );
  const [entry, set] = useState<Entry>();
  const [duplicate, offer] = useState<Entry>();
  const [rows, list] = useState<Entry[]>();
  const [filter, filterBy] = useState("all"),
    [search, find] = useState(""),
    [sort, sortBy] = useState("created");
  const [grid, layout] = useState(true);
  const [pages, page] = useState<Cursor[]>([]);
  const [automatic, choose] = useState<boolean>();
  const [busy, lock] = useState(false);
  const [error, say] = useState("");
  const [changed, update] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const port = active?.data.target.workspace === w ? active : undefined;
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector<HTMLInputElement>('input[name="url"]')?.focus();
    let live = true;
    const api = links(w);
    const fail = (e: unknown) => {
      if (live) say(message(e));
    };
    void api("privacy", {})
      .then((v) => {
        if (live) choose(!!v);
      })
      .catch(fail);
    if (intent.id)
      void api("get", { id: intent.id })
        .then((b) => {
          if (live) set(b);
        })
        .catch(fail);
    function progress(e: Event) {
      const { id, entry } = (e as CustomEvent<{ id: string; entry?: Entry }>)
        .detail;
      if (entry)
        set((prev) =>
          prev?.id === id && prev.revision < entry.revision ? entry : prev,
        );
      update((n) => n + 1);
    }
    window.addEventListener("bookmark-progress", progress);
    return () => {
      live = false;
      window.removeEventListener("bookmark-progress", progress);
      el.close();
    };
  }, [intent, w]);
  useEffect(() => {
    if (mode !== "list") return;
    let live = true;
    const timer = setTimeout(
      () => {
        void links(w)("list", {
          query: { sort, filter, search, after: pages.at(-1) },
        })
          .then((items) => {
            if (live) list(items);
          })
          .catch((e) => {
            if (live) say(message(e));
          });
      },
      search ? 160 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [sort, filter, search, pages, changed, mode, w]);
  function run(work: () => Promise<void>) {
    if (busy) return;
    lock(true);
    say("");
    void work()
      .catch((e) => say(message(e)))
      .finally(() => lock(false));
  }
  function back() {
    show("list");
    set(undefined);
    offer(undefined);
    say("");
    page([]);
    list(undefined);
  }
  function next() {
    const b = rows!.at(-1)!;
    const key =
      sort === "title" ? b.title : sort === "recent" ? b.accessed : b.created;
    page([...pages, [String(key), b.id]]);
  }
  async function place(b: Entry) {
    if (!port || port !== active || !port.ready())
      throw Error("Saved in Bookmarks. Open a board and add it there.");
    const z = await port.top(1);
    if (port !== active || !port.ready())
      throw Error("Board changed. Your bookmark is in the library.");
    const pos = intent.point ?? port.position();
    const { domain, status, image, icon, revision } = b;
    await port.commit({
      before: [],
      after: [
        {
          id: newId(),
          item: b.id,
          revision: 0,
          x: pos.x - 166,
          y: pos.y - 83,
          width: 332,
          height: 166,
          z,
          style: 1,
          color: 0,
          card: {
            title: b.title,
            text: b.description,
            revision: 1,
            bookmark: { domain, status, image, icon, revision },
          },
        },
      ],
    });
    close();
  }
  async function save(form: Form) {
    const result = await call("save", {
      ...(entry ? ref(entry) : { id: newId(), revision: 0 }),
      form,
    });
    if ("duplicate" in result) {
      offer(result.duplicate);
      return;
    }
    const b = result.entry;
    offer(undefined);
    set(b);
    invalidate(w, b);
    show("detail");
    if (result.automatic && result.changed) refresh(w, b, true);
    if (intent.point && !entry) await place(b);
    else if (!entry) back();
  }
  const running = !!entry && pending.has(entry.id);
  return (
    <dialog
      ref={dialog}
      className={"bookmarks " + (mode === "list" ? "library-view" : "")}
      aria-label="Bookmarks"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div>
        <header>
          {mode !== "list" && !intent.privacy ? (
            <button
              aria-label="Back to bookmarks"
              onClick={back}
              disabled={busy}
            >
              <ChevronLeft />
            </button>
          ) : (
            <Bookmark />
          )}
          <h2>
            {mode === "list"
              ? "Bookmarks"
              : mode === "privacy"
                ? "Bookmark privacy"
                : mode === "new"
                  ? "New bookmark"
                  : mode === "edit"
                    ? "Edit bookmark"
                    : "Bookmark details"}
          </h2>
          {mode === "list" && (
            <>
              <button
                aria-label={grid ? "List view" : "Grid view"}
                onClick={() => layout(!grid)}
              >
                {grid ? <List /> : <Grid2X2 />}
              </button>
              <button className="primary" onClick={() => show("new")}>
                <Plus />
                New bookmark
              </button>
            </>
          )}
          <button aria-label="Close bookmarks" disabled={busy} onClick={close}>
            <X />
          </button>
        </header>
        {error && <p role="alert">{error}</p>}
        {mode === "privacy" && (
          <>
            <p>{privacyText()}</p>
            <label className="link-check">
              <input
                type="checkbox"
                disabled={automatic === undefined || busy}
                checked={!!automatic}
                onChange={(e) => {
                  const automatic = e.target.checked;
                  run(async () => {
                    await call("consent", { automatic });
                    choose(automatic);
                  });
                }}
              />
              Automatically retrieve website metadata
            </label>
          </>
        )}
        {mode === "list" && (
          <>
            <section className="link-tools">
              <label>
                <Search />
                <input
                  aria-label="Filter bookmarks"
                  placeholder="Search title, domain or URL"
                  maxLength={120}
                  value={search}
                  onChange={(e) => {
                    find(e.target.value);
                    page([]);
                  }}
                />
              </label>
              <select
                aria-label="Show bookmarks"
                value={filter}
                onChange={(e) => {
                  filterBy(e.target.value);
                  page([]);
                }}
              >
                <option value="all">All bookmarks</option>
                <option value="favorite">Favorites</option>
                <option value="unplaced">Unplaced</option>
                <option value="unavailable">Unavailable</option>
              </select>
              <select
                aria-label="Sort bookmarks"
                value={sort}
                onChange={(e) => {
                  sortBy(e.target.value);
                  page([]);
                }}
              >
                <option value="created">Newest first</option>
                <option value="title">Title</option>
                <option value="recent">Recently opened</option>
              </select>
            </section>
            {!rows && !error && <p>Loading bookmarks…</p>}
            {rows?.length === 0 && (
              <p>
                {search || filter !== "all" || pages.length
                  ? "No bookmarks on this page."
                  : "Save links here or paste a website address onto an open board."}
              </p>
            )}
            <section className={grid ? "link-grid" : "link-list"}>
              {rows?.map((b) => (
                <button
                  key={b.id}
                  className="link-card"
                  onClick={() => {
                    set(b);
                    show("detail");
                    say("");
                  }}
                >
                  <Picture w={w} entry={b} />
                  <span className="link-summary">
                    <small>
                      <Picture w={w} entry={b} icon />
                      {b.domain}
                      {b.favorite && <Star fill="currentColor" />}
                    </small>
                    <strong>{b.title}</strong>
                    {grid && <span>{b.description || b.url}</span>}
                    <small>
                      {pending.has(b.id) ? "Refreshing…" : b.status}
                      {!b.placed && " · Unplaced"}
                    </small>
                  </span>
                </button>
              ))}
            </section>
            <footer>
              <button onClick={() => show("privacy")}>
                Metadata {automatic ? "on" : "off"}
              </button>
              <span />
              <button
                aria-label="Previous bookmarks"
                disabled={!pages.length}
                onClick={() => page(pages.slice(0, -1))}
              >
                <ChevronLeft />
              </button>
              {pages.length + 1}
              <button
                aria-label="Next bookmarks"
                disabled={rows?.length !== 20}
                onClick={next}
              >
                <ChevronRight />
              </button>
            </footer>
          </>
        )}
        {(mode === "new" || mode === "edit") && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              run(() =>
                save({
                  url: String(data.get("url")).trim(),
                  title: String(data.get("title")),
                  description: String(data.get("description")),
                  favorite: data.has("favorite"),
                  independent: !!duplicate,
                }),
              );
            }}
          >
            <label>
              Website URL
              <input
                autoFocus
                type="url"
                name="url"
                required
                maxLength={4096}
                placeholder="https://example.com"
                defaultValue={entry?.url ?? intent.url}
                onChange={() => offer(undefined)}
              />
            </label>
            <label>
              Title override
              <input
                name="title"
                placeholder="Use website title"
                maxLength={256}
                defaultValue={entry?.customTitle ?? ""}
              />
            </label>
            <label>
              Description override
              <textarea
                name="description"
                placeholder="Use website description"
                maxLength={1024}
                defaultValue={entry?.customDescription ?? ""}
              />
            </label>
            <label className="link-check">
              <input
                type="checkbox"
                name="favorite"
                defaultChecked={entry?.favorite}
              />{" "}
              Favorite
            </label>
            <p>
              {automatic
                ? "Automatic metadata is on. Saving a new URL contacts this site and its preview hosts."
                : "Saved locally. No automatic website requests."}
            </p>
            {duplicate && (
              <>
                <p>Already saved as “{duplicate.title}”.</p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (intent.point && !entry) run(() => place(duplicate));
                    else {
                      set(duplicate);
                      offer(undefined);
                      show("detail");
                    }
                  }}
                >
                  Use existing bookmark
                </button>
              </>
            )}
            <footer>
              <button
                type="button"
                onClick={() => (entry ? show("detail") : back())}
                disabled={busy}
              >
                Cancel
              </button>
              <span />
              <button className="primary" disabled={busy}>
                {duplicate
                  ? "Save independently"
                  : entry
                    ? "Save changes"
                    : intent.point
                      ? "Save to board"
                      : "Save bookmark"}
              </button>
            </footer>
          </form>
        )}
        {mode === "detail" && entry && (
          <>
            <section className="link-focus">
              <Picture entry={entry} w={w} />
              <div>
                <small>
                  <Picture entry={entry} icon w={w} />
                  {entry.domain}
                </small>
                <h3>{entry.title}</h3>
                <p>{entry.description}</p>
              </div>
            </section>
            <input
              aria-label="Saved URL"
              readOnly
              value={entry.url}
              onFocus={(e) => e.target.select()}
            />
            <p role="status">
              {running
                ? "Retrieving metadata…"
                : (errors.get(entry.id) ?? entry.status)}
              {entry.fetched &&
                " · Cached " + new Date(entry.fetched).toLocaleString()}
              {!entry.placed && " · Unplaced"}
            </p>
            <section className="link-tools">
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  run(async () => set(await call("open", ref(entry))))
                }
              >
                <ArrowUpRight />
                Open website
              </button>
              <button
                onClick={() =>
                  run(async () => {
                    try {
                      await navigator.clipboard.writeText(entry.url);
                      externalCopy();
                    } catch {
                      throw Error(
                        "Select the saved URL and copy it using your keyboard.",
                      );
                    }
                  })
                }
              >
                <Copy />
                Copy URL
              </button>
              <button
                disabled={busy || running}
                onClick={() => {
                  offer(undefined);
                  show("edit");
                }}
              >
                Edit
              </button>
              {port && (
                <button disabled={busy} onClick={() => run(() => place(entry))}>
                  <Plus />
                  Add to board
                </button>
              )}
            </section>
            <footer>
              {running ? (
                <button
                  onClick={() =>
                    run(async () => {
                      await call("cancel", { id: entry.id });
                    })
                  }
                >
                  Cancel refresh
                </button>
              ) : (
                <button
                  title="Contact this site and preview hosts once"
                  disabled={busy}
                  onClick={() => refresh(w, entry, false)}
                >
                  <RefreshCw />
                  Refresh metadata
                </button>
              )}
              <span />
              <button
                disabled={busy || entry.placed}
                className="remove-link"
                onClick={() => {
                  if (
                    window.confirm("Permanently remove this unplaced bookmark?")
                  )
                    run(async () => {
                      await call("remove", ref(entry));
                      back();
                    });
                }}
              >
                Remove bookmark
              </button>
            </footer>
            {entry.placed && (
              <p>
                Delete placements on their boards before removing this bookmark.
              </p>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}
