import { lazy, Suspense, useRef, useEffect, useState } from "react";
import {
  MousePointer2,
  Bookmark,
  Paperclip,
  StickyNote,
  Type,
  Undo2,
  Redo2,
  Grid2X2,
  Ellipsis,
  Pencil,
  Trash2,
  Group,
  Ungroup,
} from "lucide-react";
import type { Shape, Point, Card } from "./geometry";
import { palette } from "./renderer";
import { colors } from "./overlay";
import "./editing.css";

import type { View } from "./overlay";
import type { Data } from "./commands";
const RichNote = lazy(() => import("../editor/RichNote"));
export type Draft = {
  style: number;
  at: Point;
  shape?: Shape;
  data: Data;
  view: () => View;
  position?: () => void;
  track: (fn?: () => void) => void;
  loaded: (p: Shape) => void;
  close: () => void;
  save: (card: Card, independent?: boolean) => Promise<void>;
};
type Props = {
  count: number;
  grouped: boolean;
  editable: boolean;
  dark: boolean;
  grid: boolean;
  color?: number;
  undo: boolean;
  redo: boolean;
  busy: boolean;
  menu?: Point;
  draft?: Draft;
  notice: string;
  run: (name: string, card?: Card) => void;
};
function Form({
  draft,
  run,
  busy,
  notice,
}: Required<Pick<Props, "draft" | "run" | "busy" | "notice">>) {
  const ref = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label="Edit card"
      onCancel={(e) => {
        e.preventDefault();
        run("cancel");
      }}
    >
      <form
        className="card-editor"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const title = draft.shape?.card?.title ?? "Text";
          const text = String(form.get("text"));
          const size = (s: string) => new TextEncoder().encode(s).length;
          if (size(title) > 256 || size(text) > 1500) {
            setError(
              "Use up to 256 bytes for the title and 1,500 bytes for text.",
            );
            return;
          }
          run("save", {
            title,
            text,
            revision: draft.shape?.card?.revision ?? 0,
          });
        }}
      >
        <h2>{draft.shape ? "Edit" : "New"} text card</h2>
        <textarea
          aria-label="Card text"
          name="text"
          autoFocus
          placeholder="Write something…"
          rows={6}
          defaultValue={draft.shape?.card?.text}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter")
              e.currentTarget.form?.requestSubmit();
          }}
        />
        {(error || notice) && <span role="alert">{error || notice}</span>}
        <div className="actions">
          <button disabled={busy} type="button" onClick={() => run("cancel")}>
            Cancel
          </button>
          <button disabled={busy} className="primary">
            {draft.shape ? "Save" : "Add card"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
const actions = {
  edit: "Edit card",
  copy: "Copy",
  cut: "Cut",
  duplicate: "Duplicate",
  paste: "Paste",
  group: "Group",
  ungroup: "Ungroup",
  front: "Bring to front",
  forward: "Bring forward",
  backward: "Send backward",
  back: "Send to back",
  left: "Align left",
  center: "Center horizontally",
  right: "Align right",
  top: "Align top",
  middle: "Center vertically",
  bottom: "Align bottom",
  horizontal: "Distribute horizontally",
  vertical: "Distribute vertically",
  all: "Select all",
  delete: "Delete",
  text: "New text",
  note: "New note",
  bookmark: "New bookmark",
};
function Menu({
  at,
  run,
  keys,
}: {
  at: Point;
  run: Props["run"];
  keys: (keyof typeof actions)[];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    el.style.left =
      Math.max(6, Math.min(at.x, innerWidth - el.offsetWidth - 8)) + "px";
    el.style.top =
      Math.max(6, Math.min(at.y, innerHeight - el.offsetHeight - 8)) + "px";
  }, [at]);
  return (
    <dialog
      ref={ref}
      aria-label="Card actions"
      className="canvas-menu"
      onClick={(e) => {
        if (e.target === e.currentTarget) run("cancel");
      }}
      onCancel={() => run("cancel")}
    >
      {keys.map((k) => (
        <button key={k} onClick={() => run(k)}>
          {actions[k]}
        </button>
      ))}
    </dialog>
  );
}
export function Tools(props: Props) {
  const {
    run,
    count,
    draft,
    notice,
    grid,
    undo,
    redo,
    menu,
    grouped,
    editable,
  } = props;
  if (draft?.style === 2)
    return (
      <Suspense fallback={<span className="canvas-note">Opening note…</span>}>
        <RichNote draft={draft} close={draft.close} />
      </Suspense>
    );
  const keys: (keyof typeof actions)[] = count
    ? [
        "copy",
        "cut",
        "duplicate",
        "paste",
        "front",
        "forward",
        "backward",
        "back",
        "delete",
      ]
    : ["note", "text", "bookmark", "paste", "all"];
  if (count > 1)
    keys.splice(
      4,
      0,
      "group",
      "left",
      "center",
      "right",
      "top",
      "middle",
      "bottom",
    );
  if (count >= 3) keys.splice(5, 0, "horizontal", "vertical");
  if (grouped) keys.unshift("ungroup");
  if (editable) keys.unshift("edit");
  const button = (
    key: string,
    label: string,
    Icon: typeof Type,
    disabled = false,
    active?: boolean,
  ) => (
    <button
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      data-command={key}
      onClick={() => run(key)}
    >
      <Icon />
    </button>
  );
  return (
    <>
      <fieldset
        className="edit-bar"
        disabled={props.busy}
        aria-label="Canvas tools"
      >
        {button("clear", "Select", MousePointer2, false, true)}
        {button("text", "Text card", Type)}
        {button("note", "Note card", StickyNote)}
        {button("bookmark", "New bookmark", Bookmark)}
        {button("files", "Import files", Paperclip)}
        <i />
        {button("snap", "Snap to grid", Grid2X2, false, grid)}
        <i />
        {button("undo", "Undo", Undo2, !undo)}
        {button("redo", "Redo", Redo2, !redo)}
      </fieldset>
      {!!count && (
        <fieldset
          className="edit-bar selection-bar"
          disabled={props.busy}
          aria-label="Selection"
        >
          <span aria-live="polite">{count} selected</span>
          {editable && button("edit", "Edit card", Pencil)}
          <i />
          {props.color !== -1 &&
            colors.map((name, i) => (
              <button
                key={name}
                className="swatch"
                aria-label={name}
                title={name}
                aria-pressed={props.color === i}
                onClick={() => run("color" + i)}
              >
                <b style={{ background: palette(props.dark)[i] }} />
              </button>
            ))}
          <i />
          {count > 1 &&
            (grouped
              ? button("ungroup", "Ungroup", Ungroup)
              : button("group", "Group", Group))}
          {button("delete", "Delete selection", Trash2)}
          {button("more", "Arrange and more", Ellipsis)}
        </fieldset>
      )}
      {menu && <Menu at={menu} keys={keys} run={run} />}
      {draft && (
        <Form draft={draft} run={run} busy={props.busy} notice={notice} />
      )}
      {!draft && notice && (
        <button
          className="edit-notice"
          aria-live="polite"
          onClick={() => run("dismiss")}
        >
          {notice} ×
        </button>
      )}
    </>
  );
}
