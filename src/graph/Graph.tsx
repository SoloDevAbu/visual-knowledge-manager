import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { active } from "../assets/bridge";
import type { Shape } from "../canvas/geometry";
import { graph, type Item, type Edge, type Location } from "../native/graph";
import { newId, storageMessage } from "../data/storage";
import { reveal } from "../app/leave";
import { network, kinds, type Model } from "./network";
import { modal } from "./dialog";
import "./graph.css";
export function item(p: Shape): Item {
  return {
    id: p.item,
    title: p.card?.title ?? "Card",
    kind: p.card?.bookmark
      ? "bookmark"
      : p.card?.file
        ? "file"
        : p.style === 2
          ? "note"
          : "text",
  };
}
export function openGraph(w: string, start?: Item, onJump?: () => void) {
  modal("Knowledge graph", (close) => (
    <Graph {...{ w, start, close, onJump }} />
  ));
}
function action(
  w: string,
  source: string,
  target: string,
  id: string,
  remove: boolean,
) {
  return {
    key: id,
    revision: 0,
    async run(undo: boolean) {
      await graph(w)("link", {
        source,
        target,
        id,
        remove: undo ? !remove : remove,
      });
      return 0;
    },
  };
}
function Graph({
  w,
  start,
  close,
  onJump,
}: {
  w: string;
  start?: Item;
  close: () => void;
  onJump?: () => void;
}) {
  const [seed, focus] = useState(start),
    [selected, selectItem] = useState(start),
    [depth, level] = useState(1);
  const [from, link] = useState<Item>(),
    [changed, reload] = useState(0);
  const [pages, page] = useState([""]),
    [more, next] = useState("");
  const [model, set] = useState<Model>({ nodes: [], edges: [] }),
    [error, fail] = useState(""),
    [pending, wait] = useState(true);
  const [limited, limit] = useState(false);
  const [kind, filter] = useState(""),
    [relation, restrict] = useState(""),
    [cluster, group] = useState(true);
  const canvas = useRef<HTMLCanvasElement>(null),
    engine = useRef<ReturnType<typeof network> | undefined>(undefined);
  const [locations, places] = useState<Location[]>([]),
    [offsets, offset] = useState([""]);
  const pick = useCallback((item?: Item) => {
    offset([""]);
    places([]);
    selectItem(item);
  }, []);
  const [busy, saving] = useState(false);
  useEffect(() => {
    let live = true;
    async function load() {
      wait(true);
      fail("");
      limit(false);
      next("");
      const ask = graph(w),
        nodes = new Map<string, Item>(),
        edges = new Map<string, Edge>();
      const first = seed
        ? [seed]
        : await ask("nodes", { after: pages.at(-1)! });
      if (!live) return;
      if (!seed && first.length === 100) next(first.at(-1)!.id);
      for (const n of first) nodes.set(n.id, n);
      let items = [...nodes.keys()];
      for (let i = 0; i < (seed ? depth : 1) && items.length && live; i++) {
        const added: string[] = [];
        for (const incoming of [false, true]) {
          for (let skip = 0; skip < 300; skip += 100) {
            const r = await ask("neighbors", {
              items,
              incoming,
              offset: skip,
              kind: relation || undefined,
            });
            if (!live) return;
            for (const e of r.edges) {
              if (relation && e.kind !== relation) continue;
              if (!nodes.has(e.node.id)) {
                if (nodes.size === 500) {
                  limit(true);
                  continue;
                }
                nodes.set(e.node.id, e.node);
                added.push(e.node.id);
              }
              edges.set(e.id, e);
            }
            if (r.count <= skip + 100) break;
            if (skip === 200) limit(true);
          }
        }
        items = added;
      }
      if (live) set({ nodes: [...nodes.values()], edges: [...edges.values()] });
    }
    void load()
      .catch((e) => {
        if (live) fail(storageMessage(e));
      })
      .finally(() => {
        if (live) wait(false);
      });
    return () => {
      live = false;
    };
  }, [w, seed, depth, pages, changed, relation]);
  const visible = useMemo(() => {
    const nodes = model.nodes.filter((n) => !kind || kind === n.kind);
    const ids = new Set(nodes.map((n) => n.id));
    return {
      nodes,
      edges: model.edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
    };
  }, [model, kind]);
  useEffect(() => {
    if (!visible.nodes.length) return;
    const view = network(canvas.current!, visible, cluster, pick);
    engine.current = view;
    return () => {
      view.dispose();
      engine.current = undefined;
    };
  }, [visible, cluster, pick]);
  useEffect(() => {
    engine.current?.select(selected?.id ?? "");
  }, [selected, visible, cluster]);

  useEffect(() => {
    let live = true;
    if (selected)
      void graph(w)("locations", { item: selected.id, after: offsets.at(-1)! })
        .then((v) => {
          if (live) places(v);
        })
        .catch((e) => {
          if (live) fail(storageMessage(e));
        });
    return () => {
      live = false;
    };
  }, [w, selected, offsets]);
  async function mutate(
    source: string,
    target: string,
    id = newId(),
    remove = false,
  ) {
    if (busy) return;
    saving(true);
    fail("");
    const effect = action(w, source, target, id, remove);
    try {
      if (active && active.data.target.workspace === w) {
        if (!active.ready()) throw "busy";
        await active.commit({ before: [], after: [], effect });
      } else await effect.run(false);
      link(undefined);
      reload((t) => t + 1);
    } catch (e) {
      fail(
        e === "conflict"
          ? "This link exists, changed or still has visual connections."
          : storageMessage(e),
      );
    } finally {
      saving(false);
    }
  }
  function jump(d: Location) {
    close();
    onJump?.();
    reveal({ ...d, locate: true });
  }
  return (
    <div className="graph-wrap">
      <header>
        <h2>Knowledge graph</h2>
        <button aria-pressed={!seed} onClick={() => focus(undefined)}>
          Workspace
        </button>
        <button
          disabled={!selected}
          aria-pressed={!!seed}
          onClick={() => focus(selected)}
        >
          Neighborhood
        </button>
        {seed && (
          <select
            aria-label="Link depth"
            value={depth}
            onChange={(e) => level(+e.target.value)}
          >
            {[1, 2, 3].map((i) => (
              <option key={i} value={i}>
                {i} hop{i > 1 ? "s" : ""}
              </option>
            ))}
          </select>
        )}
        <button aria-label="Close graph" onClick={close}>
          ×
        </button>
      </header>
      <div className="graph-body">
        <section>
          <div className="graph-filters">
            <select
              aria-label="Content type"
              value={kind}
              onChange={(e) => {
                const kind = e.target.value;
                filter(kind);
                if (kind && selected?.kind !== kind) pick();
              }}
            >
              <option value="">All types</option>
              {Object.keys(kinds).map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            <select
              aria-label="Relationship type"
              value={relation}
              onChange={(e) => restrict(e.target.value)}
            >
              <option value="">All relationships</option>
              <option value="link">Links</option>
              <option value="mention">Mentions</option>
            </select>
            <select
              aria-label="Layout"
              value={cluster ? "cluster" : "grid"}
              onChange={(e) => group(e.target.value === "cluster")}
            >
              <option value="cluster">Clusters</option>
              <option value="grid">Grid</option>
            </select>
          </div>
          <canvas
            ref={canvas}
            tabIndex={0}
            aria-label="Graph view"
            aria-description="Drag nodes or background. Arrows select items. Plus and minus zoom."
          />
          <div className="graph-foot">
            <span>
              {pending
                ? "Loading…"
                : visible.nodes.length
                  ? visible.nodes.length +
                    " items · " +
                    visible.edges.length +
                    " links"
                  : "No items in this view"}
              {limited ? " · Partial neighborhood" : ""}
            </span>
            <button onClick={() => engine.current?.fit()}>Fit</button>
            <button onClick={() => engine.current?.fit(true)}>Reset</button>
          </div>
        </section>
        <div className="graph-panel">
          {error && <p role="alert">{error}</p>}
          {!seed && (
            <div className="wire-row">
              <button
                disabled={pages.length === 1}
                onClick={() => page(pages.slice(0, -1))}
              >
                Previous
              </button>
              <span>Page {pages.length}</span>
              <button disabled={!more} onClick={() => page([...pages, more])}>
                Next
              </button>
            </div>
          )}
          <select
            aria-label="Graph item"
            value={selected?.id ?? ""}
            onChange={(e) =>
              pick(visible.nodes.find((n) => n.id === e.target.value))
            }
          >
            <option value="">Choose an item</option>
            {visible.nodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.title}
              </option>
            ))}
          </select>
          {from && (
            <div className="wire-row">
              Link from {from.title}
              <button onClick={() => link(undefined)}>Cancel link</button>
            </div>
          )}
          {selected ? (
            <>
              <h3 style={{ color: kinds[selected.kind] }}>{selected.kind}</h3>
              <h2>{selected.title}</h2>
              {selected.kind !== "missing" && (
                <button
                  disabled={busy || from?.id === selected.id}
                  onClick={() =>
                    from ? void mutate(from.id, selected.id) : link(selected)
                  }
                >
                  {from ? "Link here" : "Link to another item"}
                </button>
              )}
              <h3>Board locations</h3>
              {locations.length ? (
                locations.map((d) => (
                  <button
                    className="graph-row"
                    key={d.shape.id}
                    onClick={() => jump(d)}
                  >
                    → {d.name} · {d.shape.id.slice(-5)}
                  </button>
                ))
              ) : (
                <small>Unplaced or unavailable</small>
              )}
              {locations.length === 25 && (
                <button
                  onClick={() =>
                    offset([...offsets, locations.at(-1)!.shape.id])
                  }
                >
                  More placements
                </button>
              )}
              {offsets.length > 1 && (
                <button onClick={() => offset(offsets.slice(0, -1))}>
                  Back
                </button>
              )}
              {[true, false].map((incoming) => (
                <Neighbors
                  key={selected.id + incoming + changed}
                  {...{ w, incoming, selected, pick, mutate }}
                />
              ))}
            </>
          ) : (
            <>
              <h2>Explore your workspace</h2>
              <p>
                Select an item to view its board locations, links and mentions.
                Drag the background to pan.
              </p>
              {Object.entries(kinds).map(([k, c]) => (
                <div key={k}>
                  <span style={{ color: c }}>●</span> {k}
                </div>
              ))}
              <p>
                Solid arrows show links. Dashed arrows show note references.
                Each page includes nearby items.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
function Neighbors({
  w,
  selected,
  incoming,
  pick,
  mutate,
}: {
  w: string;
  selected: Item;
  incoming: boolean;
  pick: (item: Item) => void;
  mutate: (s: string, t: string, id: string, remove: boolean) => Promise<void>;
}) {
  const [offset, page] = useState(0),
    [list, set] = useState<{ edges: Edge[]; count: number }>(),
    [error, fail] = useState("");
  useEffect(() => {
    let live = true;
    void graph(w)("neighbors", { items: [selected.id], incoming, offset })
      .then((r) => {
        if (live) set(r);
      })
      .catch((e) => {
        if (live) fail(storageMessage(e));
      });
    return () => {
      live = false;
    };
  }, [w, selected, incoming, offset]);
  return (
    <>
      <h3>
        {incoming ? "Incoming" : "Outgoing"} · {list?.count ?? "…"}
      </h3>
      {error}
      {list?.edges.map((e) => (
        <div key={e.id} className="graph-entry">
          <button className="graph-row" onClick={() => pick(e.node)}>
            {e.both ? "↔" : incoming ? "←" : "→"} {e.node.title}
            <small>
              {e.kind === "mention"
                ? "Mention"
                : e.visual
                  ? "Connector"
                  : "Link"}
            </small>
          </button>
          {e.kind === "link" && !e.visual && (
            <button
              aria-label={"Remove link to " + e.node.title}
              onClick={() => {
                if (
                  window.confirm(
                    "Remove this logical link? Both items will be kept.",
                  )
                )
                  void mutate(e.source, e.target, e.id, true);
              }}
            >
              ×
            </button>
          )}
        </div>
      ))}
      {offset > 0 && (
        <button onClick={() => page(offset - 100)}>Previous links</button>
      )}
      {list && offset + 100 < list.count && (
        <button onClick={() => page(offset + 100)}>More links</button>
      )}
    </>
  );
}
