import { useEffect, useRef, useState } from "react";
import { LayoutTemplate, Plus, Search, X } from "lucide-react";
import { finishEditing } from "../app/leave";
import { storageMessage } from "../data/storage";
import type { Controller } from "../features/library/model";
import {
  changeTemplate,
  desktopTemplates,
  listTemplates,
  type Page,
} from "../native/templates";
import { Preview, type Layout } from "./Preview";
import layouts from "./layouts.json";
import "./templates.css";

type Props = {
  workspace: string;
  board?: string;
  close: () => void;
  go: Controller["go"];
};
const starters: Layout[] = layouts.map((layout, builtin) => ({
  ...layout,
  builtin,
})) as Layout[];
const categories = ["All", ...new Set(layouts.map((v) => v.category)), "Saved"];
const labels = {
  apply: "New board name",
  save: "Template name",
  rename: "Rename template",
  duplicate: "Name the copy",
  delete: "Delete template",
};
type Action = keyof typeof labels;

export default function Templates({ workspace, board, go, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [category, choose] = useState("All");
  const [term, filter] = useState("");
  const [selection, select] = useState<Layout>();
  const [action, mode] = useState<Action>("apply");
  const [name, edit] = useState<string>();
  const [offset, page] = useState(0);
  const [version, reload] = useState(0);
  const [result, loaded] = useState<{
    key: string;
    data?: Page;
    failure?: string;
  }>();
  const [busy, disable] = useState(false);
  const [error, fail] = useState("");
  const saved = category === "Saved";
  const key = JSON.stringify([workspace, term, offset, version]);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (!saved) return;
    let active = true;
    const timer = setTimeout(
      () =>
        void listTemplates(workspace, term.trim(), offset).then(
          (data) => {
            if (active) loaded({ key, data });
          },
          (err) => {
            if (active) loaded({ key, failure: storageMessage(err) });
          },
        ),
      100,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [key, offset, saved, term, workspace]);
  const current = result?.key === key ? result : undefined;
  const visible: Layout[] = saved
    ? (current?.data?.rows ?? [])
    : starters.filter(
        (v) =>
          (category === "All" || v.category === category) &&
          [v.name, v.description]
            .join(" ")
            .toLowerCase()
            .includes(term.trim().toLowerCase()),
      );
  const selected = selection ?? visible[0];
  const title = name ?? selected?.name ?? "";
  function reset(next: Action = "apply", layout?: Layout) {
    select(layout);
    mode(next);
    fail("");
    edit(
      next === "save"
        ? ""
        : next === "duplicate"
          ? selected?.name + " copy"
          : undefined,
    );
  }
  function browse(group: string, query: string, at = 0) {
    reset();
    choose(group);
    filter(query);
    page(at);
  }
  async function perform(target?: string) {
    if (busy) return;
    disable(true);
    fail("");
    try {
      if (!(await finishEditing())) {
        fail("Save your note before continuing.");
        return;
      }
      const name = title.trim();
      if (action === "apply" && selected) {
        const changed = await changeTemplate(workspace, {
          op: "apply",
          builtin: selected.builtin,
          id: selected.id,
          name: target ? selected.name : name,
          board: target,
        });
        if (!changed?.board) throw new Error();
        close();
        window.dispatchEvent(
          new CustomEvent("inbox-changed", { detail: { fit: target } }),
        );
        if (!target) go({ kind: "board", workspace, id: changed.board });
        return;
      }
      if (action === "save" && board)
        await changeTemplate(workspace, { op: "save", name, board });
      else if (action !== "apply" && action !== "save" && selected?.id) {
        const id = selected.id;
        await changeTemplate(
          workspace,
          action === "delete" ? { op: action, id } : { op: action, id, name },
        );
      } else return;
      reload((n) => n + 1);
      browse("Saved", action === "delete" ? "" : name);
    } catch (e) {
      fail(
        e === "invalid"
          ? "Check the name and board limits before retrying."
          : storageMessage(e),
      );
    } finally {
      disable(false);
    }
  }
  return (
    <dialog
      className="tpl"
      ref={dialog}
      aria-label="Board templates"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <fieldset disabled={busy}>
        <header>
          <h2>
            <LayoutTemplate size={21} /> Board templates
          </h2>
          {board && (
            <button disabled={!desktopTemplates} onClick={() => reset("save")}>
              <Plus size={16} />
              Save current board
            </button>
          )}
          <button aria-label="Close templates" onClick={close}>
            <X size={18} />
          </button>
        </header>
        <div className="tpl-filter">
          <label>
            <Search size={16} />
            <input
              type="search"
              maxLength={64}
              aria-label="Filter templates"
              placeholder="Find a template"
              value={term}
              onChange={(e) => browse(category, e.target.value)}
            />
          </label>
          {categories.map((c) => (
            <button
              key={c}
              aria-pressed={c === category}
              onClick={() => browse(c, "")}
            >
              {c}
            </button>
          ))}
        </div>
        <div className="tpl-grid" key={category + offset}>
          {visible.map((layout) => (
            <button
              key={layout.id ?? layout.builtin}
              aria-pressed={layout === selected && action !== "save"}
              onClick={() => reset("apply", layout)}
            >
              <Preview layout={layout} />
              <strong>{layout.name}</strong>
              <span>
                {layout.description ??
                  `${layout.cards.length} cards · Saved in this workspace`}
              </span>
            </button>
          ))}
          {!visible.length && (
            <p>
              {saved && !current
                ? "Loading templates…"
                : saved && current?.failure
                  ? current.failure
                  : term
                    ? "No matching templates."
                    : "Save a board to reuse its layout here."}
            </p>
          )}
        </div>
        {saved && (offset > 0 || current?.data?.more) && (
          <div className="tpl-controls">
            <button
              disabled={!offset}
              onClick={() => browse(category, term, offset - 12)}
            >
              Previous
            </button>
            <button
              disabled={!current?.data?.more}
              onClick={() => browse(category, term, offset + 12)}
            >
              Next
            </button>
          </div>
        )}
        <div className="tpl-footer">
          {selected?.id && action === "apply" && (
            <div className="tpl-controls">
              <button onClick={() => reset("rename", selected)}>Rename</button>
              <button onClick={() => reset("duplicate", selected)}>
                Duplicate
              </button>
              <button onClick={() => reset("delete", selected)}>Delete</button>
            </div>
          )}
          {action === "save" && (
            <p>
              Save 1–128 cards, their content and internal connections in this
              workspace. Files reuse local assets. Limit 2 MiB and 256
              connections.
            </p>
          )}
          {(selected || action === "save") && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void perform();
              }}
            >
              {action === "delete" ? (
                <span>
                  Delete “{selected?.name}”? Existing boards will stay intact.
                </span>
              ) : (
                <label>
                  {labels[action]}
                  <input
                    value={title}
                    maxLength={256}
                    required
                    onChange={(e) => edit(e.target.value)}
                  />
                </label>
              )}
              {action === "apply" ? (
                board && (
                  <button
                    type="button"
                    disabled={!desktopTemplates}
                    onClick={() => void perform(board)}
                  >
                    Add to current board
                  </button>
                )
              ) : (
                <button type="button" onClick={() => reset()}>
                  Cancel
                </button>
              )}
              <button
                type="submit"
                className="primary"
                disabled={!desktopTemplates || !title.trim()}
              >
                {action === "apply"
                  ? "Create board"
                  : action === "save"
                    ? "Save template"
                    : action === "duplicate"
                      ? "Duplicate"
                      : labels[action]}
              </button>
            </form>
          )}
          {!desktopTemplates && (
            <p>Open the desktop app to create or save boards.</p>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      </fieldset>
    </dialog>
  );
}
