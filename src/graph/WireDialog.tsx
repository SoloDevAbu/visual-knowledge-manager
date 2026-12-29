import { useEffect, useState } from "react";
import type { BoardPort } from "../assets/bridge";
import type { Shape, Stack } from "../canvas/geometry";
import type { Pair, Wire } from "../native/graph";
import { storageMessage } from "../data/storage";
import { initial, pair } from "./Connections";
import { modal } from "./dialog";
type Save = (v: Pair | null, old?: Wire) => Promise<void>;
export function manage(
  port: BoardPort,
  selected: Shape[],
  wires: Wire[],
  old: Wire | undefined,
  save: Save,
) {
  modal(
    "Connections",
    (close) => <Form {...{ port, selected, wires, old, save, close }} />,
    port.signal,
  );
}
function Form({
  port,
  selected,
  wires,
  old,
  save,
  close,
}: {
  port: BoardPort;
  selected: Shape[];
  wires: Wire[];
  old?: Wire;
  save: Save;
  close: () => void;
}) {
  const [row, set] = useState(old);
  const blank = () => initial(selected[0]?.id ?? "", selected[1]?.id ?? "");
  const [v, change] = useState(() => (old ? pair(old) : blank()));
  const [page, load] = useState<Shape[]>([]),
    [after, more] = useState<Stack["after"]>();
  const [error, fail] = useState(""),
    [busy, wait] = useState(false);
  const names = new Map([...page, ...selected].map((p) => [p.id, p]));
  const title = (id: string) =>
    names.get(id)?.card?.title || "Card " + id.slice(-6);
  useEffect(() => {
    let live = true;
    void port.data
      .stack({ ascending: true, after, limit: 100 })
      .then((p) => {
        if (live) load(p);
      })
      .catch((e) => {
        if (live) fail(storageMessage(e));
      });
    return () => {
      live = false;
    };
  }, [port, after]);
  const style = v.style;
  async function submit(next: Pair | null) {
    if (busy) return;
    wait(true);
    try {
      await save(next, row);
      close();
    } catch (e) {
      fail(
        e === "conflict"
          ? "Connection already exists or changed. Reopen and try again."
          : storageMessage(e),
      );
      wait(false);
    }
  }
  return (
    <form
      className="wire-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(v);
      }}
    >
      <h2>
        Connections
        <button type="button" onClick={close} aria-label="Close connections">
          ×
        </button>
      </h2>
      <select
        aria-label="Visible connections"
        value={row?.id ?? ""}
        onChange={(e) => {
          const r = wires.find((p) => p.id === e.target.value);
          set(r);
          change(r ? pair(r) : blank());
          fail("");
        }}
      >
        <option value="">New connection</option>
        {wires.map((r) => (
          <option key={r.id} value={r.id}>
            {r.style.label || title(r.a.id) + " → " + title(r.b.id)}
          </option>
        ))}
      </select>
      {(["a", "b"] as const).map((k) => (
        <label key={k}>
          {k === "a" ? "From" : "To"}
          <select
            required
            value={v[k]}
            onChange={(e) => change({ ...v, [k]: e.target.value })}
          >
            <option value="">Choose a card</option>
            {[...new Set([...names.keys(), v[k]])].filter(Boolean).map((id) => (
              <option key={id} value={id}>
                {title(id)} · {id.slice(-5)}
              </option>
            ))}
          </select>
        </label>
      ))}
      {(after || page.length === 100) && (
        <button
          type="button"
          onClick={() => {
            const p = page.at(-1);
            more(page.length === 100 && p ? [p.z, p.id] : undefined);
          }}
        >
          {page.length === 100 ? "Next 100 cards" : "First cards"}
        </button>
      )}
      <label>
        Label
        <input
          maxLength={128}
          value={style.label}
          onChange={(e) =>
            change({ ...v, style: { ...style, label: e.target.value } })
          }
        />
      </label>
      <div className="wire-row">
        {(["route", "dash", "color"] as const).map((k) => (
          <label key={k}>
            {k === "route" ? "Path" : k === "dash" ? "Line" : "Color"}
            <select
              value={style[k]}
              onChange={(e) =>
                change({ ...v, style: { ...style, [k]: +e.target.value } })
              }
            >
              {{
                route: ["Straight", "Curved", "Orthogonal"],
                dash: ["Solid", "Dashed", "Dotted"],
                color: ["Jade", "Blue", "Violet", "Amber", "Rose", "Slate"],
              }[k].map((l, i) => (
                <option key={l} value={i}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <div className="wire-row">
        <label>
          Thickness
          <input
            type="range"
            min={1}
            max={6}
            value={style.width}
            onChange={(e) =>
              change({ ...v, style: { ...style, width: +e.target.value } })
            }
          />
        </label>
        <label>
          <span>
            <input
              type="checkbox"
              checked={style.both}
              onChange={(e) =>
                change({ ...v, style: { ...style, both: e.target.checked } })
              }
            />{" "}
            Bidirectional
          </span>
        </label>
      </div>
      {error && <span role="alert">{error}</span>}
      <div className="wire-row">
        <button
          type="button"
          onClick={async () => {
            const p = names.get(v.a);
            const g = await import("./Graph");
            close();
            g.openGraph(port.data.target.workspace, p && g.item(p));
          }}
        >
          Explore links
        </button>
        {row && (
          <button
            className="danger"
            disabled={busy}
            type="button"
            onClick={() => void submit(null)}
          >
            Delete
          </button>
        )}
        <button
          className="primary"
          disabled={busy || !v.a || !v.b || v.a === v.b}
        >
          {row ? "Save changes" : "Connect"}
        </button>
      </div>
    </form>
  );
}
