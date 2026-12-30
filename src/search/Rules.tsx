import { Plus, X } from "lucide-react";
import { kinds, type Query, type Rule, type Tag } from "./model";
const options = {
  kind: "Content type",
  tag: "Tag",
  title: "Title contains",
  text: "Text contains",
  createdAfter: "Created from",
  createdBefore: "Created through",
  modifiedAfter: "Modified from",
  modifiedBefore: "Modified through",
  media: "File MIME type",
  minBytes: "Minimum bytes",
  maxBytes: "Maximum bytes",
  domain: "Bookmark domain",
  metadata: "Custom field",
};
function dateOf(value: string) {
  if (!value) return "";
  const d = new Date(Number(value));
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
export function Rules({
  query: q,
  tags,
  update,
}: {
  query: Query;
  tags: Tag[];
  update: (q: Query) => void;
}) {
  function set(i: number, r?: Rule) {
    const rules = q.rules.slice();
    if (r) rules[i] = r;
    else rules.splice(i, 1);
    update({ ...q, rules });
  }
  return (
    <section className="us-rules">
      <div>
        Match{" "}
        <select
          aria-label="Combine rules"
          value={q.any ? "any" : "all"}
          onChange={(e) => update({ ...q, any: e.target.value === "any" })}
        >
          <option value="all">all conditions</option>
          <option value="any">any condition</option>
        </select>
        <button
          disabled={q.rules.length >= 12}
          onClick={() => set(q.rules.length, { field: "kind", value: "note" })}
        >
          <Plus size={15} />
          Condition
        </button>
      </div>
      {q.rules.map((r, i) => {
        const date = /After|Before/.test(r.field);
        const choices =
          r.field === "tag"
            ? tags
            : r.field === "kind"
              ? kinds.map((id) => ({ id, name: id }))
              : null;
        const value = (v: string) => set(i, { ...r, value: v });
        return (
          <div key={i}>
            <select
              aria-label="Condition"
              value={r.field}
              onChange={(e) =>
                set(i, {
                  field: e.target.value,
                  value: e.target.value === "kind" ? "note" : "",
                })
              }
            >
              {Object.entries(options).map(([field, name]) => (
                <option key={field} value={field}>
                  {name}
                </option>
              ))}
            </select>
            {r.field === "metadata" && (
              <input
                placeholder="Field name"
                value={r.name ?? ""}
                onChange={(e) => set(i, { ...r, name: e.target.value })}
              />
            )}
            {choices ? (
              <select
                aria-label="Value"
                value={r.value}
                onChange={(e) => value(e.target.value)}
              >
                <option value="">Choose…</option>
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                aria-label="Value"
                placeholder="Value"
                type={
                  date ? "date" : r.field.endsWith("Bytes") ? "number" : "text"
                }
                value={date ? dateOf(r.value) : r.value}
                onChange={(e) => {
                  const v = e.target.value;
                  value(
                    date && v
                      ? String(
                          new Date(
                            v +
                              (r.field.endsWith("Before")
                                ? "T23:59:59.999"
                                : "T00:00:00"),
                          ).getTime(),
                        )
                      : v,
                  );
                }}
              />
            )}
            <button aria-label="Remove condition" onClick={() => set(i)}>
              <X size={15} />
            </button>
          </div>
        );
      })}
    </section>
  );
}
