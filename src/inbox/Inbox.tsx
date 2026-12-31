import { useEffect, useReducer, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  Archive,
  Bookmark,
  Files,
  Inbox as Tray,
  NotebookText,
  Text,
  X,
} from "lucide-react";
import { finishEditing, reveal } from "../app/leave";
import { launch } from "../assets/bridge";
import { library } from "../bookmarks/bridge";
import type { Controller } from "../features/library/model";
import { graph } from "../native/graph";
import {
  choices,
  inbox,
  type Capture,
  type Captures,
  type Draft,
  type Mutation,
} from "../native/inbox";
import type { Named } from "../search/model";
import "./inbox.css";

type Props = {
  workspace: string;
  board?: string;
  item?: string;
  go: Controller["go"];
  close: () => void;
};
const icons = {
  text: Text,
  note: NotebookText,
  file: Files,
  bookmark: Bookmark,
};
const empty = { state: "inbox", kind: "", term: "", tag: "", offset: 0 };
const options = (rows: Named[]) =>
  rows.map(({ id, name }) => (
    <option key={id} value={id}>
      {name}
    </option>
  ));

export default function Inbox({ workspace, board, go, close, item }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const [filters, filter] = useState(empty);
  const [page, show] = useState<Captures>();
  const [selected, select] = useState<string[]>([]);
  const [destination, setBoard] = useState(board ?? "");
  const [label, setTag] = useState("");
  const [catalog, setCatalog] = useState<{
    tags: Named[];
    boards: Named[];
    offset: number;
    more: boolean;
  }>({ tags: [], boards: [], offset: 0, more: false });
  const [draft, edit] = useState<
    Draft & { row: Pick<Capture, "id" | "asset" | "kind">; readonly: boolean }
  >();
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const [version, refresh] = useReducer((n: number) => n + 1, 0);
  const { state, term, kind, offset, tag } = filters;
  const pending = state === "inbox";
  useEffect(() => {
    if (!item) return;
    let live = true;
    void inbox<Draft & { readonly: boolean }>(workspace, {
      op: "detail",
      id: item,
    })
      .then((data) => {
        if (live)
          edit({ ...data, row: { id: item, kind: "note", asset: null } });
      })
      .catch(() => {
        if (live) report("This capture is no longer available.");
      });
    return () => {
      live = false;
    };
  }, [item, workspace]);
  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    window.addEventListener("inbox-changed", refresh);
    return () => {
      window.removeEventListener("inbox-changed", refresh);
      dialog.close();
    };
  }, []);
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(
      () => {
        void inbox<Captures>(workspace, {
          op: "list",
          state,
          term,
          tag: tag || null,
          kind: kind || null,
          offset,
        })
          .then((data) => {
            if (live) {
              show(data);
              select((ids) =>
                ids.filter((id) => data.rows.some((row) => row.id === id)),
              );
            }
          })
          .catch(() => {
            if (live)
              report("Could not load captures. Check your filters or retry.");
          });
      },
      term ? 100 : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [workspace, state, term, tag, kind, offset, version]);
  useEffect(() => {
    let live = true;
    const start = catalog.offset;
    void choices(workspace, start)
      .then(({ tags, boards }) => {
        if (live)
          setCatalog((prev) => ({
            boards: start ? [...prev.boards, ...boards] : boards,
            tags: start ? [...prev.tags, ...tags] : tags,
            offset: start,
            more: Math.max(tags.length, boards.length) === 40,
          }));
      })
      .catch(() => {
        if (live) report("Could not load tags or boards.");
      });
    return () => {
      live = false;
    };
  }, [workspace, catalog.offset]);

  function change(next: Partial<typeof empty>) {
    filter({ ...filters, offset: 0, ...next });
    select([]);
    show(undefined);
    report("");
  }
  async function run(task: () => Promise<void>) {
    wait(true);
    report("");
    try {
      await task();
    } catch {
      report(
        "Could not complete the action. Check the content and destination, then retry.",
      );
    } finally {
      wait(false);
    }
  }
  function mutate(command: Mutation) {
    void run(async () => {
      await inbox(workspace, command);
      edit(undefined);
      change({});
      refresh();
    });
  }
  function details(row: Capture) {
    void run(async () => {
      const draft = await inbox<Draft>(workspace, { op: "detail", id: row.id });
      edit({ ...draft, row, readonly: !pending || row.placed });
    });
  }
  function open(row: Capture) {
    void run(async () => {
      if (!(await finishEditing())) {
        report("Save the open editor before leaving this board.");
        return;
      }
      const [target] = await graph(workspace)("locations", {
        item: row.id,
        after: "",
      });
      if (target) {
        flushSync(() => {
          close();
          go({ kind: "board", id: target.board, workspace });
        });
        reveal({ ...target, locate: true });
      } else if (row.asset || row.kind === "bookmark") {
        flushSync(close);
        if (row.asset) launch("library", undefined, row.asset);
        else library({ id: row.id });
      } else {
        report("This capture no longer has a placement.");
        refresh();
      }
    });
  }
  const tagControls = options(catalog.tags);
  const all = page?.rows.map((row) => row.id) ?? [];
  return (
    <dialog
      className="capture-inbox"
      ref={modal}
      aria-label="Capture inbox"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy && !draft) close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="ci-bar ci-title">
        <Tray size={21} />
        <strong>Capture inbox</strong>
        <span>{page?.count ?? "…"} pending</span>
        <button
          aria-label="Close inbox"
          disabled={busy || !!draft}
          onClick={close}
        >
          <X size={18} />
        </button>
      </div>
      {error && (
        <div role="alert">
          {error}{" "}
          <button
            disabled={busy}
            onClick={() => {
              report("");
              refresh();
            }}
          >
            Retry loading
          </button>
        </div>
      )}
      {draft ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.readonly && !busy)
              mutate({
                op: "edit",
                id: draft.row.id,
                title: draft.title,
                body: draft.body,
                revision: draft.revision,
              });
          }}
        >
          <label>
            {draft.row.asset ? "Card title" : "Title"}
            <input
              required
              maxLength={256}
              readOnly={draft.readonly}
              value={draft.title}
              onChange={(e) => edit({ ...draft, title: e.target.value })}
            />
          </label>
          {!draft.row.asset && (
            <label>
              {draft.row.kind === "bookmark" ? "Web address" : "Content"}
              <textarea
                readOnly={draft.readonly}
                value={draft.body}
                onChange={(e) => edit({ ...draft, body: e.target.value })}
              />
            </label>
          )}
          <div className="ci-bar">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                edit(undefined);
                report("");
              }}
            >
              {draft.readonly ? "Back" : "Cancel"}
            </button>
            {!draft.readonly && (
              <button
                className="ci-primary"
                disabled={busy || !draft.title.trim()}
                type="submit"
              >
                Save changes
              </button>
            )}
          </div>
        </form>
      ) : (
        <>
          <div className="ci-bar">
            <select
              aria-label="View"
              value={state}
              onChange={(e) => change({ state: e.target.value })}
            >
              <option value="inbox">Inbox</option>
              <option value="filed">Filed</option>
              <option value="archived">Archived</option>
            </select>
            <input
              type="search"
              value={term}
              placeholder="Filter captures…"
              aria-label="Filter captures"
              maxLength={128}
              onChange={(e) => change({ term: e.target.value })}
            />
            <select
              aria-label="Type"
              value={kind}
              onChange={(e) => change({ kind: e.target.value })}
            >
              <option value="">All types</option>
              {Object.keys(icons).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by tag"
              value={tag}
              onChange={(e) => change({ tag: e.target.value })}
            >
              <option value="">All tags</option>
              {tagControls}
            </select>
            {catalog.more && (
              <button
                onClick={() =>
                  setCatalog({
                    ...catalog,
                    more: false,
                    offset: catalog.offset + 40,
                  })
                }
              >
                More boards &amp; tags
              </button>
            )}
          </div>
          <div className="ci-results">
            {!page ? (
              <p role="status">Loading captures…</p>
            ) : !all.length ? (
              <p>
                {term || tag || kind || offset
                  ? "No matching captures."
                  : pending
                    ? "Your inbox is clear. Quick captures without a board will appear here."
                    : "No captures here."}
              </p>
            ) : (
              page.rows.map((row) => {
                const Icon = icons[row.kind];
                const names = catalog.tags
                  .filter((t) => row.tags.includes(t.id))
                  .map((t) => t.name);
                return (
                  <div className="ci-row" key={row.id}>
                    <input
                      type="checkbox"
                      aria-label={"Select " + row.title}
                      checked={selected.includes(row.id)}
                      onChange={(e) =>
                        select(
                          e.target.checked
                            ? [...selected, row.id]
                            : selected.filter((id) => id !== row.id),
                        )
                      }
                    />
                    <Icon size={18} />
                    <div>
                      <strong>{row.title}</strong>
                      <span>{row.snippet}</span>
                      <small>
                        {row.kind} ·{" "}
                        {new Date(row.created).toLocaleDateString()}
                        {names.map((t) => " · " + t)}
                        {row.tags.length > names.length &&
                          " +" + (row.tags.length - names.length)}
                      </small>
                    </div>
                    {!row.placed && (
                      <button disabled={busy} onClick={() => details(row)}>
                        {pending ? "Edit" : "View"}
                      </button>
                    )}
                    {(row.placed || row.asset || row.kind === "bookmark") && (
                      <button disabled={busy} onClick={() => open(row)}>
                        Open
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
          <div className="ci-bar">
            <label>
              <input
                type="checkbox"
                checked={!!all.length && selected.length === all.length}
                disabled={!all.length || busy}
                onChange={(e) => select(e.target.checked ? all : [])}
              />{" "}
              {selected.length ? selected.length + " selected" : "Select page"}
            </label>
            <span className="ci-space" />
            <button
              disabled={!offset || busy}
              onClick={() => change({ offset: offset - 20 })}
            >
              Previous
            </button>
            <span>{1 + offset / 20}</span>
            <button
              disabled={!page?.more || busy}
              onClick={() => change({ offset: offset + 20 })}
            >
              Next
            </button>
          </div>
          {!!selected.length && (
            <fieldset disabled={busy} className="ci-bar">
              {pending && (
                <>
                  <select
                    aria-label="Destination"
                    value={destination}
                    onChange={(e) => setBoard(e.target.value)}
                  >
                    <option value="">Choose board</option>
                    {options(catalog.boards)}
                  </select>
                  <button
                    className="ci-primary"
                    disabled={!destination}
                    onClick={() =>
                      mutate({
                        op: "file",
                        items: selected,
                        board: destination,
                      })
                    }
                  >
                    Move to board
                  </button>
                </>
              )}
              {!!catalog.tags.length && (
                <>
                  <select
                    aria-label="Assign tag"
                    value={label}
                    onChange={(e) => setTag(e.target.value)}
                  >
                    <option value="">Choose tag</option>
                    {tagControls}
                  </select>
                  {[false, true].map((remove) => (
                    <button
                      key={String(remove)}
                      disabled={!label}
                      onClick={() =>
                        mutate({
                          op: "tag",
                          items: selected,
                          tag: label,
                          remove,
                        })
                      }
                    >
                      {remove ? "Remove" : "Add"} tag
                    </button>
                  ))}
                </>
              )}
              {state !== "filed" && (
                <button
                  onClick={() =>
                    mutate({
                      op: "archive",
                      items: selected,
                      restore: !pending,
                    })
                  }
                >
                  <Archive size={15} />
                  {pending ? "Archive" : "Restore"}
                </button>
              )}
            </fieldset>
          )}
        </>
      )}
    </dialog>
  );
}
