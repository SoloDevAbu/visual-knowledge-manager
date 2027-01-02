import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { Command, X, ArrowUpDown } from "lucide-react";
import { finishEditing, reveal } from "../app/leave";
import { launch } from "../assets/bridge";
import { library } from "../bookmarks/bridge";
import { source, type NodeRef } from "../data/organization";
import type { Shape } from "../canvas/geometry";
import { refOf, useLibrary } from "../features/library/model";
import { useTheme } from "../state/theme";
import { openCapture } from "../native/capture";
import {
  persist,
  restore,
  type Session,
  type Tab,
} from "../native/productivity";
import { timeline, visit } from "./history";
import { format, binding, ignored, combination, type Action } from "./registry";
import "./productivity.css";

const Exchange = lazy(() => import("../exchange/Exchange"));
const Inbox = lazy(() => import("../inbox/Inbox"));
const Templates = lazy(() => import("../templates/Templates"));
const Palette = lazy(() =>
  import("./Dialogs").then((m) => ({ default: m.Palette })),
);
const Shortcuts = lazy(() =>
  import("./Dialogs").then((m) => ({ default: m.Shortcuts })),
);
type Transfer = "Board" | "Documents" | "Package";
type Panel =
  "Review" | Transfer | "palette" | "shortcuts" | "inbox" | "templates";
type Props = {
  shell: HTMLElement;
  collapse: () => void;
  create: (folder?: boolean) => void;
  find: () => void;
  refreshBoard: () => void;
};
type Item = {
  workspace: string;
  item: string;
  title: string;
  placement: string;
};
const empty: Session = { tabs: [], pinned: [], recent: [], keys: {} };
const unavailable = "This location is no longer available.";
function target({ workspace, id }: Tab): NodeRef {
  return { kind: "board", workspace, id };
}

export default function Productivity({
  shell,
  collapse,
  create,
  find,
  refreshBoard,
}: Props) {
  const { current, route, w, panel, show, change, go } = useLibrary();
  const native = useTheme((s) => s.status.startsWith("Local"));
  const board = current?.kind === "board" ? current.id : undefined;
  const [modal, open] = useState<Panel>();
  const [focus, toggle] = useState(false);
  const [inboxItem, selectItem] = useState<string>();
  const [notice, warn] = useState("");
  const [items, remember] = useState<Item[]>([]);
  const [state, set] = useState<Session>();
  const writable = useRef(false);
  const session = state ?? empty;
  const { tabs, keys } = session;
  const selected = tabs.findIndex((t) => t.id === board);
  const tabList = useRef<HTMLDivElement>(null);
  function update(patch: Partial<Session>) {
    set((prev) => ({ ...(prev ?? empty), ...patch }));
  }
  useEffect(() => {
    let live = true;
    if (native)
      void restore()
        .then((data) => {
          if (!live || !Array.isArray(data?.tabs)) return;
          writable.current = true;
          set(data);
        })
        .catch(() => {
          if (live)
            warn("Could not load tabs and shortcuts. Changes are temporary.");
        });
    const shortcuts = () => open("shortcuts");
    const inbox = (e: Event) => {
      const { workspace, id } = (e as CustomEvent).detail;
      if (workspace !== useTheme.getState().prefs.workspace) return;
      selectItem(id);
      open("inbox");
    };
    window.addEventListener("open-capture-inbox", inbox);
    const refresh = () =>
      useTheme.setState(({ generation: g }) => ({
        generation: { ...g, trail: g.trail + 1, boards: g.boards + 1 },
      }));
    window.addEventListener("vkm-shortcuts", shortcuts);
    window.addEventListener("inbox-changed", refresh);
    return () => {
      live = false;
      window.removeEventListener("open-capture-inbox", inbox);
      window.removeEventListener("vkm-shortcuts", shortcuts);
      window.removeEventListener("inbox-changed", refresh);
    };
  }, [native]);
  const saved = useRef<Session>(undefined);
  useEffect(() => {
    if (!state || !writable.current) return;
    if (saved.current)
      void persist(state).catch(() =>
        warn("Tabs and shortcuts could not be saved."),
      );
    saved.current = state;
  }, [state]);
  useEffect(() => {
    if (!current || route === "settings") return;
    timeline.enter(refOf(current));
  }, [current, route]);
  if (board && current) {
    const next = visit(tabs, { workspace: w, id: board, title: current.title });
    if (next !== tabs) update({ tabs: next });
  } else if (current && focus) toggle(false);
  useEffect(() => {
    tabList.current
      ?.querySelector("[aria-current]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);
  useEffect(() => {
    function visited(e: Event) {
      const p = (e as CustomEvent<Shape>).detail;
      const entry = {
        workspace: w,
        item: p.item,
        placement: p.id,
        title: p.card?.title || "Untitled card",
      };
      remember((old) =>
        [entry, ...old.filter((i) => i.item !== p.item)].slice(0, 12),
      );
    }
    window.addEventListener("vkm-visited", visited);
    return () => window.removeEventListener("vkm-visited", visited);
  }, [w]);
  const active = !!board && focus;
  useEffect(() => {
    shell.classList.toggle("pd-focus", active);
    return () => shell.classList.remove("pd-focus");
  }, [shell, active]);
  function close() {
    selectItem(undefined);
    open(undefined);
  }
  async function jump(to: NodeRef, index?: number) {
    if (!(await finishEditing())) return false;
    try {
      const path = await source(native).trail(to);
      if (path.at(-1)?.workspace !== to.workspace) throw "missing";
      if (index !== undefined) timeline.travel(index);
      go(to);
      return true;
    } catch (e) {
      if (e === "missing") update({ tabs: tabs.filter((t) => t.id !== to.id) });
      warn(
        e === "missing" ? unavailable : "Could not open location. Try again.",
      );
      return false;
    }
  }
  async function recent(i: Item) {
    const { graph } = await import("../native/graph");
    const rows = await graph(w)("locations", { item: i.item, after: "" });
    const row = rows.find((r) => r.shape.id === i.placement) ?? rows[0];
    if (!row) {
      warn(unavailable);
      return;
    }
    flushSync(() => go({ workspace: w, kind: "board", id: row.board }));
    reveal({ ...row, locate: true });
  }
  function cycle(delta: number) {
    const index =
      selected < 0 ? 0 : (tabs.length + selected + delta) % tabs.length;
    return jump(target(tabs[index]!));
  }
  async function remove(index: number) {
    const next = tabs.filter((_, i) => i !== index);
    if (index === selected) {
      if (!(await finishEditing())) return;
      const adjacent = next[index] ?? next.at(-1);
      if (adjacent) {
        if (!(await jump(target(adjacent)))) return;
      } else go("home");
    }
    update({ tabs: next });
  }
  function reorder(from: number, to: number) {
    if (from === to || !tabs[from] || !tabs[to]) return;
    const copy = tabs.slice();
    copy.splice(to, 0, ...copy.splice(from, 1));
    update({ tabs: copy });
  }
  const actions: Action[] = [];
  function add(
    id: string,
    label: string,
    run: Action["run"],
    shortcut?: string,
    enabled = true,
  ) {
    actions.push({ id, label, run: enabled ? run : undefined, shortcut });
  }
  const local = native && !!w;
  add("capture", "Quick capture", openCapture, undefined, native);
  add("inbox", "Capture inbox", () => open("inbox"), undefined, local);
  add(
    "templates",
    "Board templates",
    () => open("templates"),
    undefined,
    local,
  );
  function transfer(tab: Transfer) {
    const { prefs } = useTheme.getState();
    if (
      (prefs.workspace ?? "") !== (w ?? "") ||
      (route !== "settings" && (prefs.board ?? undefined) !== board)
    ) {
      warn("Wait for the active board to finish opening, then retry.");
      return;
    }
    open(tab);
  }
  add(
    "exportBoard",
    "Export board",
    () => transfer("Board"),
    undefined,
    !!board,
  );
  add(
    "documents",
    "Import files or export notes",
    () => transfer("Documents"),
    undefined,
    local,
  );
  add(
    "package",
    "Import or export portable package",
    () => transfer("Package"),
    undefined,
    native,
  );
  add("search", "Universal search", find, "Mod+K", local);
  add("board", "New board", () => create(), "Mod+N", !!w);
  add("folder", "New folder", () => create(true), "Mod+Shift+N", !!w);
  for (const [id, label] of Object.entries({
    note: "New note",
    text: "Text card",
    bookmark: "New bookmark",
    files: "Import files",
    fit: "Fit to content",
    grid: "Toggle grid",
    undo: "Undo",
    redo: "Redo",
    snap: "Snap to grid",
    reset: "Reset camera",
    pen: "Draw with pen",
    pencil: "Draw with pencil",
    highlighter: "Highlighter",
    erase: "Stroke eraser",
    hand: "Hand tool",
    shapes: "Shapes",
    sticky: "Sticky note",
    organize: "Frames and layouts",
  })) {
    const tool = () =>
      document.querySelector<HTMLButtonElement>(
        `[data-command="${id}"],[data-action="${id}"]`,
      );
    add(
      id,
      label,
      () => tool()?.click(),
      undefined,
      !!board && (!modal || !!tool()?.matches(":enabled")),
    );
  }
  add(
    "favorite",
    current?.favorite ? "Unpin favorite board" : "Pin favorite board",
    () => change(current!, { type: "favorite", value: !current!.favorite }),
    undefined,
    !!board,
  );
  add(
    "focus",
    active ? "Exit distraction-free mode" : "Distraction-free mode",
    () => toggle(!active),
    "Shift+F11",
    !!board,
  );
  add(
    "graph",
    "Knowledge graph",
    async () => {
      const m = await import("../graph/Graph");
      m.openGraph(
        w,
        undefined,
        route === "settings" ? () => go("home") : undefined,
      );
    },
    undefined,
    !!w,
  );
  add("assets", "Asset library", () => launch("library"), undefined, !!w);
  add("bookmarks", "Bookmarks", () => library(), undefined, !!w);
  add(
    "rename",
    "Rename current location",
    () => show({ mode: "rename", node: current! }),
    "F2",
    !!current && route !== "settings",
  );
  add("workspace", "Switch workspace", () => show({ mode: "switch" }));
  add("all", "All boards", () => go("all"), undefined, !!w);
  add("favorites", "Favorite boards", () => go("favorites"), undefined, !!w);
  add("recent", "Recently visited boards", () => go("recent"), undefined, !!w);
  add("sidebar", "Toggle sidebar", collapse, "Mod+B");
  add("next", "Next tab", () => cycle(1), "Mod+PageDown", tabs.length > 1);
  add(
    "previous",
    "Previous tab",
    () => cycle(-1),
    "Mod+PageUp",
    tabs.length > 1,
  );
  add(
    "close",
    "Close tab",
    () => remove(selected),
    "Mod+Shift+F4",
    selected >= 0,
  );
  for (const [id, label, delta] of [
    ["back", "Back", -1],
    ["forward", "Forward", 1],
  ] as const) {
    const index = () => timeline.index + delta;
    add(
      id,
      label,
      () => {
        const i = index();
        if (timeline.stops[i]) return jump(timeline.stops[i]!, i);
      },
      delta < 0 ? "Alt+ArrowLeft" : "Alt+ArrowRight",
      !modal || !!timeline.stops[index()],
    );
  }
  add("settings", "Settings", () => go("settings"));
  add("shortcuts", "Keyboard shortcuts", () => open("shortcuts"));
  add("palette", "Command palette", () => open("palette"), "Mod+Shift+P");
  for (const i of items)
    if (i.workspace === w)
      actions.push({
        id: i.item,
        label: i.title,
        group: "Visited",
        run: () => recent(i),
      });
  async function execute(action: Action) {
    if (!action.run) return;
    if (modal) flushSync(close);
    if (
      !["capture", "palette", "shortcuts"].includes(action.id) &&
      !(await finishEditing())
    )
      return;
    try {
      await action.run();
      if (!action.group && action.id !== "palette")
        set((prev) => ({
          ...(prev ?? empty),
          recent: [
            action.id,
            ...(prev?.recent ?? []).filter((id) => id !== action.id),
          ].slice(0, 10),
        }));
    } catch {
      warn("Action unavailable. Please try again.");
    }
  }
  useEffect(() => {
    function press(e: KeyboardEvent) {
      if (panel || modal || ignored(e)) return;
      if (e.key === "Escape" && active) {
        toggle(false);
        return;
      }
      const combo = combination(e);
      if (!combo) return;
      const action = actions.find(
        (a) => !a.group && binding(a, keys) === combo,
      );
      if (!action?.run) return;
      e.preventDefault();
      void execute(action);
    }
    function command(e: Event) {
      const id = (e as CustomEvent<string>).detail;
      if (modal || panel || document.querySelector("dialog[open]")) {
        if (id === "openPackage")
          warn("Finish this dialog, then reopen the package.");
        return;
      }
      if (id === "openPackage") {
        void finishEditing().then((ok) => {
          if (ok) open("Review");
        });
        return;
      }
      const action = actions.find((a) => a.id === id && !a.group);
      if (action?.run) void execute(action);
      else warn(unavailable);
    }
    if (native) window.addEventListener("vkm-command", command);
    window.addEventListener("keydown", press);
    return () => {
      window.removeEventListener("keydown", press);
      window.removeEventListener("vkm-command", command);
    };
  });
  const dialog = {
    actions: actions.filter((a) => !a.group),
    session,
    update,
    native,
    close,
  };
  const props = { workspace: w, board, close, go };
  const palette = actions.find((a) => a.id === "palette")!;
  const shortcut = format(binding(palette, keys));
  return (
    <>
      {session.pinned
        .map((id) => actions.find((a) => a.id === id && a.run))
        .filter((a) => !!a)
        .slice(0, 2)
        .map((a) => (
          <button
            className="pd-quick"
            key={a.id}
            title={a.label}
            aria-label={"Run " + a.label}
            onClick={() => void execute(a)}
          >
            <span>{a.label}</span>
          </button>
        ))}
      <button
        className="pd-launch"
        title={shortcut || "Command palette"}
        aria-label="Command palette"
        onClick={() => open("palette")}
      >
        <Command />
        <span>Commands</span>
        {shortcut && <kbd>{shortcut}</kbd>}
      </button>
      <button
        aria-label="Import and export"
        title="Import and export"
        onClick={async () => {
          if (await finishEditing())
            transfer(board ? "Board" : w ? "Documents" : "Package");
        }}
      >
        <ArrowUpDown />
      </button>
      {notice &&
        createPortal(
          <button className="pd-notice" onClick={() => warn("")}>
            {notice}
            <X />
          </button>,
          shell.querySelector("main")!,
        )}
      {tabs.length > 0 &&
        (tabs.length > 1 || !board) &&
        createPortal(
          <div
            ref={tabList}
            className="pd-tabs"
            aria-label="Open boards"
            role="group"
          >
            {tabs.map((t, i) => (
              <div
                key={t.id}
                data-current={i === selected}
                draggable
                onDragStart={(e) =>
                  e.dataTransfer.setData("application/x-board-tab", t.id)
                }
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  reorder(
                    tabs.findIndex(
                      (tab) =>
                        tab.id ===
                        e.dataTransfer.getData("application/x-board-tab"),
                    ),
                    i,
                  );
                }}
              >
                <button
                  aria-label={"Switch to " + t.title}
                  aria-current={i === selected ? "page" : undefined}
                  onClick={() => void jump(target(t))}
                  onKeyDown={(e) => {
                    if (
                      e.shiftKey &&
                      ["ArrowRight", "ArrowLeft"].includes(e.key)
                    ) {
                      e.preventDefault();
                      reorder(i, i + (e.key === "ArrowLeft" ? -1 : 1));
                    }
                  }}
                  title={t.title + " · Shift + arrow keys to reorder"}
                >
                  <span>{t.title}</span>
                </button>
                <button
                  aria-label={"Close " + t.title}
                  onClick={() => void remove(i)}
                >
                  <X />
                </button>
              </div>
            ))}
          </div>,
          shell.querySelector("main")!,
        )}
      {createPortal(
        <>
          {active && (
            <button className="pd-exit" onClick={() => toggle(false)}>
              Exit focus
            </button>
          )}
          <Suspense>
            {(modal === "Review" ||
              modal === "Board" ||
              modal === "Documents" ||
              modal === "Package") && (
              <Exchange
                initial={modal}
                close={(changed) => {
                  close();
                  if (changed) refreshBoard();
                }}
              />
            )}
            {modal === "palette" && (
              <Palette
                {...dialog}
                actions={actions.filter((a) => a !== palette)}
                execute={(a) => void execute(a)}
              />
            )}
            {modal === "shortcuts" && <Shortcuts {...dialog} />}
            {modal === "templates" && <Templates {...props} />}
            {modal === "inbox" && <Inbox {...{ ...props, item: inboxItem }} />}
          </Suspense>
        </>,
        shell,
      )}
    </>
  );
}
