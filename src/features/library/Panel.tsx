import "./menu.css";
import { DetailsForm } from "./DetailsForm";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  FolderInput,
  Layers,
  Palette,
  Pencil,
  Plus,
  Star,
  Trash2,
  X,
} from "lucide-react";
import type { Place } from "../../data/organization";
import { useTheme } from "../../state/theme";
import { newId } from "../../data/storage";
import { Pages, SymbolIcon } from "./Items";
import { useLibrary, usePage, type Panel } from "./model";

function Picker({
  mode,
  node,
}: {
  mode: "switch" | "add" | "move";
  node?: Place;
}) {
  const { go, w, change, show } = useLibrary();
  const [path, set] = useState<Place[]>([]);
  const parent = path.at(-1);
  const page = usePage(
    mode === "switch"
      ? { scope: "workspaces" }
      : {
          scope: mode === "add" ? "collections" : "branches",
          workspace: w,
          parent: parent?.id,
        },
    10,
  );
  function pick(n: Place) {
    if (mode === "switch") {
      show();
      go(n);
    } else if (mode === "add")
      void change(node!, { type: "member", add: true, collection: n.id });
    else set([...path, n]);
  }
  return (
    <div className="picker">
      {parent && <button onClick={() => set(path.slice(0, -1))}>← Back</button>}
      <Pages
        page={page}
        empty={
          <p>
            {mode === "move"
              ? "No more folders."
              : mode === "switch"
                ? "Create your first workspace."
                : "Create a collection in the sidebar first."}
          </p>
        }
      >
        {page.rows?.map((n) => (
          <button
            key={n.id}
            disabled={node?.id === n.id}
            onClick={() => pick(n)}
          >
            <SymbolIcon n={n} />
            <span className="label">{n.title}</span>
            {mode === "move" ? <ChevronRight /> : n.id === w ? <Check /> : null}
          </button>
        ))}
      </Pages>
      {mode === "switch" ? (
        <button
          className="primary"
          onClick={() => show({ mode: "new", kind: "workspace" })}
        >
          <Plus /> New workspace
        </button>
      ) : mode === "move" ? (
        <button
          className="primary"
          onClick={() =>
            void change(node!, { type: "move", parent: parent?.id ?? null })
          }
        >
          Move to {parent?.title ?? "workspace root"}
        </button>
      ) : null}
    </div>
  );
}
function copyName(title: string) {
  const text = Array.from(title);
  const encoder = new TextEncoder();
  while (encoder.encode(text.join("")).length > 251) text.pop();
  return text.join("") + " copy";
}
function Menu({ n }: { n: Place }) {
  const { show, change, current } = useLibrary();
  const board = n.kind === "board";
  const group = n.kind === "folder" || n.kind === "project";
  const member = current?.kind === "collection" && n.kind === "board";
  return (
    <>
      {group && (
        <>
          <button
            onClick={() => show({ mode: "new", kind: "board", parent: n.id })}
          >
            <Plus />
            New board
          </button>
          <button
            onClick={() => show({ mode: "new", kind: "folder", parent: n.id })}
          >
            <Plus />
            New folder
          </button>
        </>
      )}
      <button onClick={() => show({ mode: "rename", node: n })}>
        <Pencil />
        Rename <kbd aria-hidden="true">F2</kbd>
      </button>
      <button onClick={() => show({ mode: "edit", node: n })}>
        <Palette />
        Customize
      </button>
      {board && (
        <>
          <button
            onClick={() =>
              void change(n, { type: "favorite", value: !n.favorite })
            }
          >
            <Star />
            {n.favorite ? "Unfavorite" : "Favorite"}
          </button>
          <button
            onClick={() =>
              void change(n, {
                type: "duplicate",
                copy: newId(),
                title: copyName(n.title),
              })
            }
          >
            <Copy />
            Duplicate
          </button>
          <button onClick={() => show({ mode: "add", node: n })}>
            <Layers />
            Add to collection
          </button>
          {member && (
            <button
              onClick={() =>
                void change(n, {
                  type: "member",
                  add: false,
                  collection: current.id,
                })
              }
            >
              <X />
              Remove from collection
            </button>
          )}
        </>
      )}
      {(board || n.kind === "folder") && (
        <button onClick={() => show({ mode: "move", node: n })}>
          <FolderInput />
          Move to…
        </button>
      )}
      {n.kind !== "workspace" && (
        <>
          <button onClick={() => void change(n, { type: "reorder", up: true })}>
            <ArrowUp />
            Move up
          </button>
          <button
            onClick={() => void change(n, { type: "reorder", up: false })}
          >
            <ArrowDown />
            Move down
          </button>
        </>
      )}
      <button
        className="danger"
        onClick={() => show({ mode: "delete", node: n })}
      >
        <Trash2 />
        Delete {n.kind}
      </button>
    </>
  );
}
function Dialog({
  children,
  p,
  title,
}: {
  children: ReactNode;
  p: Panel;
  title: string;
}) {
  const { show } = useLibrary();
  const ref = useRef<HTMLDialogElement>(null);
  const menu = p.mode === "menu";
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog
      .querySelector<HTMLElement>(
        p.mode === "delete" ? ".actions button" : "input",
      )
      ?.focus();
    if (p.mode === "menu") {
      dialog.style.left =
        Math.max(6, Math.min(p.x ?? 0, innerWidth - dialog.offsetWidth - 8)) +
        "px";
      dialog.style.top =
        Math.max(6, Math.min(p.y ?? 0, innerHeight - dialog.offsetHeight - 8)) +
        "px";
    }
    return () => dialog.close();
  }, [p]);
  return (
    <dialog
      ref={ref}
      className={menu ? "menu" : ""}
      aria-label={title}
      onKeyDown={(e) => {
        if (!menu || !["Home", "End", "ArrowDown", "ArrowUp"].includes(e.key))
          return;
        const rows = Array.from(
          e.currentTarget.querySelectorAll("button:enabled"),
        ) as HTMLButtonElement[];
        const i = rows.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        rows[
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? rows.length - 1
              : (i + (e.key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length
        ]?.focus();
      }}
      onCancel={() => show()}
      onClick={(e) => {
        if (e.target === ref.current) show();
      }}
    >
      <div>
        {!menu && (
          <h2>
            {title}
            <button aria-label="Close" onClick={() => show()}>
              <X />
            </button>
          </h2>
        )}
        {children}
      </div>
    </dialog>
  );
}
export default function Panels({ p, error }: { p: Panel; error: string }) {
  const { change, show } = useLibrary();
  const busy = useTheme((s) => s.busy);
  if (p.mode === "rename") return null;
  const node = "node" in p ? p.node : undefined;
  const title =
    p.mode === "new"
      ? "New " + p.kind
      : p.mode === "switch"
        ? "Workspaces"
        : p.mode === "menu"
          ? "Actions"
          : p.mode === "add"
            ? "Add to collection"
            : p.mode === "move"
              ? "Move " + node!.title
              : p.mode === "edit"
                ? "Customize " + node!.kind
                : "Delete " + node!.kind + "?";
  return (
    <Dialog p={p} title={title} key={p.mode}>
      {p.mode === "new" ? (
        <DetailsForm kind={p.kind} parent={p.parent} />
      ) : p.mode === "menu" ? (
        <Menu n={p.node} />
      ) : p.mode === "edit" ? (
        <DetailsForm kind={p.node.kind} node={p.node} />
      ) : p.mode === "delete" ? (
        <>
          <p>
            Delete <strong>{p.node.title}</strong>?{" "}
            {p.node.kind === "board"
              ? "All placements and collection references will be removed. Knowledge items will be kept."
              : p.node.kind === "collection"
                ? "Only this collection and its references will be removed. Boards will be kept."
                : "Only empty " + p.node.kind + "s can be deleted."}{" "}
            Desktop records can be recovered from Trash in Settings.
          </p>
          <div className="actions">
            <button onClick={() => show()}>Cancel</button>
            <button
              className="remove"
              disabled={busy}
              onClick={() => void change(p.node, { type: "delete" })}
            >
              Delete {p.node.kind}
            </button>
          </div>
        </>
      ) : (
        <Picker mode={p.mode} node={node} />
      )}
      {error && <p role="alert">{error}</p>}
    </Dialog>
  );
}
