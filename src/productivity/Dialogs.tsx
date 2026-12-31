import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pin, Search, X, ArrowRight, RotateCcw } from "lucide-react";
import { useLibrary, useRead } from "../features/library/model";
import { inboxCount } from "../native/inbox";
import { getGlobalShortcut, setGlobalShortcut } from "../native/capture";
import type { Session } from "../native/productivity";
import {
  binding,
  combination,
  conflict,
  format,
  globalDefault,
  matches,
  score,
  type Action,
} from "./registry";

type Props = {
  actions: Action[];
  session: Session;
  update: (patch: Partial<Session>) => void;
  native: boolean;
  close: () => void;
};
function Dialog({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.querySelector("input")?.focus();
    return () => el.close();
  }, []);
  return (
    <dialog
      aria-label={title}
      className="pd-modal"
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div>{children}</div>
    </dialog>
  );
}

export function Palette({
  actions,
  session,
  update,
  native,
  close,
  execute,
}: { execute: (action: Action) => void } & Props) {
  const { w, go } = useLibrary();
  const [query, filter] = useState("");
  const [index, set] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const [count, showCount] = useState<number>();
  const { pinned, recent, keys } = session;
  const boards = useRead(
    w
      ? {
          workspace: w,
          scope: query ? "all" : "recent",
          filter: query.trim(),
          limit: 8,
          sort: "name",
        }
      : null,
  );
  useEffect(() => {
    if (!native || !w) return;
    let live = true;
    const refresh = () =>
      void inboxCount(w)
        .then((n) => {
          if (live) showCount(n);
        })
        .catch(() => {});
    refresh();
    window.addEventListener("inbox-changed", refresh);
    return () => {
      live = false;
      window.removeEventListener("inbox-changed", refresh);
    };
  }, [native, w]);
  const items = matches(
    [
      ...actions,
      ...(boards.rows ?? []).map((n) => ({
        id: n.id,
        group: "Board",
        label: n.title,
        run: () => go(n),
      })),
    ],
    query,
    pinned,
    recent,
  );
  const active = Math.min(index, items.length - 1);
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, query]);
  return (
    <Dialog title="Command palette" close={close}>
      <div className="pd-search">
        <Search />
        <input
          placeholder="Find a command or board…"
          role="combobox"
          aria-label="Find a command or board"
          aria-autocomplete="list"
          aria-controls="pd-list"
          aria-expanded
          aria-activedescendant={active >= 0 ? "cmd-" + active : undefined}
          value={query}
          maxLength={80}
          onChange={(e) => {
            filter(e.target.value);
            set(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || !items.length) return;
            if (e.key === "Enter") {
              e.preventDefault();
              execute(items[active]!);
            }
            if (["ArrowDown", "ArrowUp"].includes(e.key)) {
              e.preventDefault();
              set(
                (active + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
                  items.length,
              );
            }
          }}
        />
        <button aria-label="Dismiss palette" onClick={close}>
          <X />
        </button>
      </div>
      <div
        className="pd-list"
        id="pd-list"
        role="listbox"
        aria-label="Actions"
        ref={list}
      >
        {items.map((a, i) => {
          const pin = pinned.includes(a.id);
          return (
            <div key={a.id} className="pd-row" data-selected={active === i}>
              <button
                role="option"
                aria-selected={active === i}
                id={"cmd-" + i}
                onClick={() => execute(a)}
              >
                <span>
                  {a.group ??
                    (pin
                      ? "Pinned"
                      : recent.includes(a.id)
                        ? "Recent"
                        : "Action")}
                </span>
                <b>
                  {a.label}
                  {a.id === "inbox" && count !== undefined ? " · " + count : ""}
                </b>
                {binding(a, keys) && <kbd>{format(binding(a, keys))}</kbd>}
              </button>
              {!a.group ? (
                <button
                  title={pin ? "Unpin command" : "Pin to top"}
                  aria-label={(pin ? "Unpin " : "Pin ") + a.label}
                  aria-pressed={pin}
                  onClick={() => {
                    update({
                      pinned: pin
                        ? pinned.filter((k) => k !== a.id)
                        : [a.id, ...pinned].slice(0, 12),
                    });
                    set(0);
                  }}
                >
                  <Pin />
                </button>
              ) : (
                <ArrowRight />
              )}
            </div>
          );
        })}
        {!items.length && <p>No matching actions or boards.</p>}
      </div>
      <div className="pd-foot">
        ↑ ↓ Navigate ↵ Run Esc Close <span>Pin a command for quick access</span>
      </div>
    </Dialog>
  );
}

export function Shortcuts({
  actions,
  session: { keys },
  update,
  close,
  native,
}: Props) {
  const [query, filter] = useState("");
  const [record, set] = useState("");
  const [global, display] = useState(globalDefault);
  const [error, report] = useState("");
  const [busy, wait] = useState(false);
  useEffect(() => {
    if (native)
      void getGlobalShortcut()
        .then(display)
        .catch(() => {
          display("");
          report(
            "Global registration unavailable. Choose another combination.",
          );
        });
  }, [native]);
  async function change(id: string, key?: string) {
    if (busy) return;
    const combo =
      key ??
      (id === "global"
        ? globalDefault
        : (actions.find((a) => a.id === id)?.shortcut ?? ""));
    const problem = conflict(combo, id, actions, keys, global);
    if (problem) {
      report(problem);
      return;
    }
    if (id === "global") {
      wait(true);
      try {
        await setGlobalShortcut(combo);
        display(combo);
      } catch {
        report("Shortcut unavailable. Try a different combination.");
        return;
      } finally {
        wait(false);
      }
    } else {
      const next = { ...keys };
      if (key === undefined) delete next[id];
      else next[id] = key;
      update({ keys: next });
    }
    set("");
    report("");
  }
  function row(id: string, label: string, combo: string) {
    return (
      <div key={id} className="pd-row">
        <b>{label}</b>
        <button
          aria-label={"Record " + (id === "global" ? "global " : "") + label}
          aria-pressed={record === id}
          disabled={busy}
          onBlur={() => set("")}
          onClick={() => {
            set(id);
            report("");
          }}
          onKeyDown={(e) => {
            if (record !== id || e.key === "Tab") return;
            e.stopPropagation();
            e.preventDefault();
            if (e.key === "Escape") {
              set("");
              return;
            }
            const next = combination(e.nativeEvent);
            if (next && !e.repeat) void change(id, next);
          }}
        >
          <kbd>{record === id ? "Press keys…" : format(combo) || "Assign"}</kbd>
        </button>
        <button
          disabled={!combo || busy}
          aria-label={"Clear " + (id === "global" ? "global " : "") + label}
          title="Clear"
          onClick={() => void change(id, "")}
        >
          <X />
        </button>
        <button
          disabled={busy}
          aria-label={"Reset " + (id === "global" ? "global " : "") + label}
          title="Reset"
          onClick={() => void change(id)}
        >
          <RotateCcw />
        </button>
      </div>
    );
  }
  return (
    <Dialog title="Keyboard shortcuts" close={close}>
      <div className="pd-search">
        <strong>Keyboard shortcuts</strong>
        <input
          placeholder="Filter shortcuts…"
          aria-label="Filter shortcuts"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        <button aria-label="Close shortcuts" onClick={close}>
          <X />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="pd-list">
        {native && (
          <>
            <h3>System-wide · Ctrl/Cmd + Shift or Alt + letter or Space</h3>
            {row("global", "Quick capture", global)}
          </>
        )}
        <h3>In this app · Choose a binding to record</h3>
        {actions
          .filter(
            (a) => score(a.label + " " + format(binding(a, keys)), query) >= 0,
          )
          .map((a) => row(a.id, a.label, binding(a, keys)))}
      </div>
      <div className="pd-foot">
        Editor and system combinations are reserved.
        <button
          disabled={busy}
          onClick={() => {
            if (actions.some((a) => a.shortcut && a.shortcut === global)) {
              report("Change the global shortcut first.");
              return;
            }
            update({ keys: {} });
            report("");
          }}
        >
          Restore app defaults
        </button>
      </div>
    </Dialog>
  );
}
