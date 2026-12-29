import { useState } from "react";
import { Trash2, Copy, FolderSearch, Search, Pencil } from "lucide-react";
import {
  identity,
  key,
  newId,
  type Change,
  type Saved,
  type Query,
  type Hit,
  type Tag,
} from "./model";
type Write = (change: Change) => Promise<boolean>;
export function SavedViews({
  hidden,
  smart,
  saved,
  query,
  write,
  load,
}: {
  hidden: boolean;
  smart?: boolean;
  saved: Saved[];
  query: Query;
  write: Write;
  load: (view: Saved) => void;
}) {
  const [editing, edit] = useState<Saved>();
  return (
    <section hidden={hidden} className="us-tools">
      <form
        key={editing?.id ?? "new"}
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const data = new FormData(form);
          if (
            await write({
              op: "save",
              id: editing?.id ?? newId(),
              name: String(data.get("name")),
              smart: data.get("smart") === "yes",
              query,
            })
          ) {
            edit(undefined);
            form.reset();
          }
        }}
      >
        <input
          required
          placeholder="Name this search"
          name="name"
          defaultValue={editing?.name}
        />
        <select
          aria-label="Save as"
          name="smart"
          defaultValue={(editing?.smart ?? smart) ? "yes" : "no"}
        >
          <option value="no">Saved search</option>
          <option value="yes">Smart collection</option>
        </select>
        <button>{editing ? "Update" : "Save"}</button>
        {editing && (
          <button type="button" onClick={() => edit(undefined)}>
            Cancel
          </button>
        )}
      </form>
      {saved
        .slice()
        .sort((a, b) => Number(b.smart) - Number(a.smart))
        .map((view) => {
          const Icon = view.smart ? FolderSearch : Search;
          return (
            <div key={view.id}>
              <button
                onClick={() => {
                  load(view);
                  edit(undefined);
                }}
              >
                <Icon size={16} />
                {view.name}
              </button>
              <button
                aria-label={"Edit " + view.name}
                onClick={() => {
                  edit(view);
                  load(view);
                }}
              >
                <Pencil size={15} />
              </button>
              <button
                aria-label={"Duplicate " + view.name}
                onClick={() =>
                  void write({
                    ...view,
                    op: "save",
                    id: newId(),
                    name: view.name + " copy",
                  })
                }
              >
                <Copy size={15} />
              </button>
              <button
                aria-label={"Remove " + view.name}
                onClick={() => void write({ op: "deleteSaved", id: view.id })}
              >
                <Trash2 size={15} />
              </button>
            </div>
          );
        })}
    </section>
  );
}
export function Organize({
  tags,
  selected,
  write,
  filter,
}: {
  tags: Tag[];
  selected: Hit[];
  write: Write;
  filter: (tag: string) => void;
}) {
  const [editing, edit] = useState<Tag>();
  const [kind, choose] = useState("text");
  const one = selected.length === 1 ? selected[0] : undefined;
  return (
    <section className="us-tools">
      <form
        key={editing?.id ?? "new"}
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const data = new FormData(form);
          if (
            await write({
              op: "tag",
              id: editing?.id ?? newId(),
              name: String(data.get("name")),
              color: data.has("use") ? String(data.get("color")) : null,
            })
          ) {
            edit(undefined);
            form.reset();
          }
        }}
      >
        <input
          required
          name="name"
          placeholder="Tag name"
          defaultValue={editing?.name}
        />
        <label>
          <input name="use" type="checkbox" defaultChecked={!!editing?.color} />{" "}
          Color
        </label>
        <input
          name="color"
          aria-label="Tag color"
          type="color"
          defaultValue={editing?.color ?? "#16886d"}
        />
        <button>{editing ? "Rename" : "Create tag"}</button>
        {editing && (
          <button type="button" onClick={() => edit(undefined)}>
            Cancel
          </button>
        )}
      </form>
      {tags.map((tag) => (
        <div key={tag.id}>
          <button onClick={() => filter(tag.id)}>
            <i style={{ background: tag.color ?? "var(--muted)" }} />
            {tag.name} · {tag.uses}
          </button>
          {[false, true].map((remove) => (
            <button
              key={String(remove)}
              disabled={!selected.length}
              onClick={() =>
                void write({
                  op: "assign",
                  items: selected.map(key),
                  tag: tag.id,
                  remove,
                })
              }
            >
              {remove ? "Remove" : "Apply"}
            </button>
          ))}
          <button aria-label={"Edit " + tag.name} onClick={() => edit(tag)}>
            <Pencil size={15} />
          </button>
          <button
            aria-label={"Delete " + tag.name}
            onClick={() => void write({ op: "deleteTag", id: tag.id })}
          >
            <Trash2 size={15} />
          </button>
        </div>
      ))}
      <p>{selected.length} selected · Choose one result to edit fields</p>
      {one && (
        <div key={identity(one)} className="us-fields">
          {one.fields.map((f) => (
            <button
              key={f.name}
              title="Remove field"
              onClick={() =>
                void write({ ...f, op: "field", item: key(one), value: null })
              }
            >
              {f.name} · {f.value}
              <Trash2 size={14} />
            </button>
          ))}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const data = new FormData(form);
              if (
                await write({
                  op: "field",
                  item: key(one),
                  name: String(data.get("name")),
                  kind,
                  value: String(data.get("value")),
                })
              )
                form.reset();
            }}
          >
            <input required name="name" placeholder="Field name" />
            <select
              aria-label="Field type"
              value={kind}
              onChange={(e) => choose(e.target.value)}
            >
              {["text", "number", "date", "boolean"].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            {kind === "boolean" ? (
              <select name="value" aria-label="Boolean value">
                <option>true</option>
                <option>false</option>
              </select>
            ) : (
              <input
                name="value"
                required
                type={kind}
                step="any"
                placeholder="Field value"
              />
            )}
            <button>Set field</button>
          </form>
        </div>
      )}
    </section>
  );
}
