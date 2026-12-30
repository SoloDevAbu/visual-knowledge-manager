import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import type { Advanced } from "../canvas/advanced";
import { bounds, type Shape } from "../canvas/geometry";
import type { Command } from "../canvas/history";
import { storageMessage } from "../data/storage";
import { addTo, dissolve, fold, wrap, type Kind } from "./container";
import { arrange } from "./arrange";
import type { Mode } from "./layout";
import { minimap } from "./minimap";
import "./organization.css";

const modes: Record<Mode, string> = {
  horizontal: "Horizontal row",
  vertical: "Vertical column",
  grid: "Grid",
  tree: "Tree",
  hierarchy: "Hierarchy",
  mind: "Mind map",
  left: "Align left",
  top: "Align top",
  center: "Align horizontal centers",
  middle: "Align vertical centers",
};
function message(e: unknown) {
  return e instanceof Error ? e.message : storageMessage(e);
}
function title(p: Shape) {
  return p.card?.title ?? "Item " + p.id.slice(-5);
}
function order(p: Shape) {
  return p.org?.rank ?? p.z;
}
type Options = {
  port: Advanced;
  rows: Shape[];
  close: () => void;
  showMap: boolean;
  toggle: () => void;
  signal: AbortSignal;
};
function Panel({ port, rows, close, showMap, toggle, signal }: Options) {
  const [tab, page] = useState("Containers");
  const [busy, wait] = useState(false),
    [error, fail] = useState("");
  const [mode, layout] = useState<Mode>("grid"),
    [gap, spacing] = useState(40),
    [anchor, align] = useState("");
  const [kind, choose] = useState<Kind>("frame"),
    [name, label] = useState("");
  const containers = rows
    .filter((p) => p.org?.kind && !p.org?.hidden)
    .sort((a, b) => (a.org?.path?.length ?? 0) - (b.org?.path?.length ?? 0));
  const [target, change] = useState(containers[0]?.id);
  const owner = containers.find((p) => p.id === target);
  const [rank, sequence] = useState<number | undefined>();
  const locked = rows.some((p) => p.org?.locked);
  const [frames, list] = useState<Shape[]>(),
    [slide, present] = useState<number>();
  const visible = frames?.filter((p) => !p.org?.hidden);
  const active = slide === undefined ? undefined : visible?.[slide];
  const aligning = ["left", "top", "center", "middle"].includes(mode);
  useEffect(() => {
    if (tab !== "Navigate") return;
    let live = true;
    void port
      .frames()
      .then((v) => {
        if (live)
          list(
            v
              .filter((p) => p.org?.kind === "frame")
              .sort((a, b) => order(a) - order(b) || a.id.localeCompare(b.id)),
          );
      })
      .catch((e) => {
        if (live) fail(message(e));
      });
    return () => {
      live = false;
    };
  }, [port, tab]);
  useEffect(() => {
    if (!active) return;
    const box = port.surface.parentElement!;
    box.classList.add("presenting");
    function fit() {
      if (active && !signal.aborted) port.fit(bounds([active]));
    }
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    box
      .querySelector<HTMLButtonElement>(".slide-tools button:last-child")
      ?.focus();
    return () => {
      observer.disconnect();
      box.classList.remove("presenting");
    };
  }, [active, port, signal]);
  async function save(command: () => Command | Promise<Command>) {
    if (busy) return;
    wait(true);
    fail("");
    try {
      const result = await command();
      if (signal.aborted) return;
      if (!port.ready() || rows !== port.selection())
        throw Error("Selection changed. Reopen the tools and try again.");
      await port.commit(result);
      if (!signal.aborted) close();
    } catch (e) {
      if (!signal.aborted) {
        fail(message(e));
        wait(false);
      }
    }
  }
  if (active && visible && slide !== undefined) {
    return (
      <div
        className="slide-stage"
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") present(Math.max(0, slide - 1));
          else if (e.key === "ArrowRight")
            present(Math.min(visible.length - 1, slide + 1));
          else if (e.key === "Tab") {
            const buttons = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>(
                "button:enabled",
              ),
            );
            buttons[
              (buttons.indexOf(e.target as HTMLButtonElement) +
                (e.shiftKey ? -1 : 1) +
                buttons.length) %
                buttons.length
            ]?.focus();
          } else return;
          e.preventDefault();
        }}
      >
        <div className="slide-tools">
          <button
            disabled={!slide}
            onClick={() => present(slide - 1)}
            aria-label="Previous frame"
          >
            ←
          </button>
          <span aria-live="polite">
            {slide + 1} / {visible.length} · {title(active)}
          </span>
          <button
            disabled={slide + 1 === visible.length}
            onClick={() => present(slide + 1)}
            aria-label="Next frame"
          >
            →
          </button>
          <button onClick={close}>End presentation</button>
        </div>
      </div>
    );
  }
  const anchors = [
    ...new Map(
      rows.filter((p) => !p.org?.locked).map((p) => [p.cluster ?? p.id, p]),
    ).values(),
  ];
  return (
    <div className="organizer">
      <div className="org-line">
        <strong>Frames and layouts</strong>
        <button aria-label="Close organization" onClick={close}>
          ×
        </button>
      </div>
      <div className="org-line">
        {["Containers", "Arrange", "Navigate"].map((t) => (
          <button
            key={t}
            aria-pressed={t === tab}
            disabled={busy}
            onClick={() => {
              page(t);
              fail("");
            }}
          >
            {t}
          </button>
        ))}
      </div>
      <fieldset disabled={busy}>
        {tab === "Containers" && (
          <>
            <div className="org-line">
              <select
                aria-label="Container type"
                value={kind}
                onChange={(e) => choose(e.target.value as Kind)}
              >
                <option value="frame">Frame</option>
                <option value="section">Section</option>
                <option value="group">Group</option>
              </select>
              <input
                aria-label="Container name"
                placeholder="Name"
                maxLength={64}
                value={name}
                onChange={(e) => label(e.target.value)}
              />
            </div>
            <button
              className="go"
              disabled={locked}
              onClick={() =>
                void save(async () => {
                  const z = await port.top(1);
                  return {
                    before: rows,
                    after: wrap(rows, kind, name, port.state().c, z, z),
                  };
                })
              }
            >
              {rows.length ? "Wrap selection" : "Create empty " + kind}
            </button>
            {rows.length > 0 && (
              <button
                onClick={() =>
                  void save(() => ({
                    before: rows,
                    after: rows.map((p) => ({
                      ...p,
                      org: { ...p.org, locked: !locked },
                    })),
                  }))
                }
              >
                {locked ? "Unlock" : "Lock"} selection
              </button>
            )}
            {owner && !locked && (
              <>
                <hr />
                <select
                  aria-label="Manage container"
                  value={target}
                  onChange={(e) => {
                    change(e.target.value);
                    sequence(undefined);
                  }}
                >
                  {containers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {title(p)} · {p.org?.kind}
                    </option>
                  ))}
                </select>
                <div className="org-line">
                  <button
                    onClick={() =>
                      void save(() => ({
                        before: rows,
                        after: fold(rows, owner),
                      }))
                    }
                  >
                    {owner.org?.collapsed ? "Expand" : "Collapse"}
                  </button>
                  <button
                    title="Remove the container and keep all its contents"
                    onClick={() =>
                      void save(() => ({
                        before: rows,
                        after: dissolve(rows, owner),
                      }))
                    }
                  >
                    Dissolve
                  </button>
                </div>
                {!owner.org?.path?.length &&
                  !owner.org?.collapsed &&
                  rows.some((p) => p.cluster !== owner.id) && (
                    <button
                      onClick={() =>
                        void save(() => ({
                          before: rows,
                          after: addTo(rows, owner),
                        }))
                      }
                    >
                      Add selection to container
                    </button>
                  )}
                <div className="org-line">
                  {owner.org?.kind === "frame" && (
                    <label>
                      Order
                      <input
                        type="number"
                        min={-2147483648}
                        max={2147483647}
                        value={rank ?? order(owner)}
                        onChange={(e) => sequence(+e.target.value)}
                      />
                    </label>
                  )}
                  <button
                    disabled={!name.trim() && rank === undefined}
                    onClick={() =>
                      void save(() => {
                        if (
                          rank !== undefined &&
                          (!Number.isInteger(rank) ||
                            Math.abs(rank) > 2147483647)
                        )
                          throw Error(
                            "Use a whole order number up to 2,147,483,647.",
                          );
                        return {
                          before: [owner],
                          after: [
                            {
                              ...owner,
                              org: { ...owner.org, rank: rank ?? order(owner) },
                              card: {
                                ...owner.card!,
                                title: name.trim() || title(owner),
                              },
                            },
                          ],
                          content: true,
                        };
                      })
                    }
                  >
                    Update name / order
                  </button>
                </div>
              </>
            )}
          </>
        )}
        {tab === "Arrange" && (
          <>
            <select
              aria-label="Layout"
              value={mode}
              onChange={(e) => layout(e.target.value as Mode)}
            >
              {Object.entries(modes).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            {aligning ? (
              <label>
                Align to
                <select value={anchor} onChange={(e) => align(e.target.value)}>
                  {anchors.slice(0, 500).map((p) => (
                    <option key={p.id} value={p.id}>
                      {title(p)}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label>
                Spacing
                <input
                  type="number"
                  min="0"
                  max="2048"
                  value={gap}
                  onChange={(e) => spacing(+e.target.value)}
                />
              </label>
            )}
            <small>
              Groups stay together. Locked elements stay in place. Undo reverts
              the whole arrangement.
            </small>
            <button
              className="go"
              disabled={anchors.length < 2}
              onClick={() =>
                void save(() => arrange(port, rows, mode, gap, anchor, signal))
              }
            >
              Apply layout
            </button>
          </>
        )}
        {tab === "Navigate" && (
          <>
            <button onClick={toggle}>
              {showMap ? "Hide" : "Show"} minimap
            </button>
            <button
              className="go"
              onClick={() => present(0)}
              disabled={!visible?.length}
            >
              Present frames
            </button>
            {frames?.length === 0 && (
              <small>Create a frame to start a presentation.</small>
            )}
            {frames?.map((p) => (
              <button
                key={p.id}
                disabled={p.org?.hidden}
                onClick={() => {
                  port.fit(bounds([p]));
                  close();
                }}
              >
                {order(p)} · {title(p)}
                {p.org?.hidden ? " (hidden)" : ""}
              </button>
            ))}
          </>
        )}
      </fieldset>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

export function install(port: Advanced) {
  const board = port.surface.parentElement!;
  let map: ReturnType<typeof minimap> | undefined,
    hide: (() => void) | undefined;
  function closeMap() {
    map?.dispose();
    map = undefined;
  }
  port.onPaint = () => map?.paint();
  port.signal.addEventListener(
    "abort",
    () => {
      hide?.();
      closeMap();
      delete port.onPaint;
    },
    { once: true },
  );
  return () => {
    if (hide) {
      hide();
      return;
    }
    if (port.signal.aborted || !port.ready()) return;
    const host = document.createElement("div");
    host.className = "org-host";
    host.role = "dialog";
    host.ariaLabel = "Frames and layouts";
    board.append(host);
    const root = createRoot(host);
    const controller = new AbortController();
    const { signal } = controller;
    function close() {
      if (signal.aborted) return;
      controller.abort();
      host.remove();
      hide = undefined;
      queueMicrotask(() => root.unmount());
      if (!port.signal.aborted) port.surface.focus();
    }
    hide = close;
    host.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Escape") close();
    };
    window.addEventListener(
      "pointerdown",
      (e) => {
        if (
          !host.contains(e.target as Node) &&
          !(e.target as HTMLElement).closest(
            '[aria-label="Frames and layouts"]',
          )
        )
          close();
      },
      { signal, capture: true },
    );
    function toggle() {
      if (map) closeMap();
      else map = minimap(port, closeMap);
      close();
    }
    root.render(
      <Panel
        {...{
          port,
          rows: port.selection(),
          close,
          toggle,
          showMap: !!map,
          signal,
        }}
      />,
    );
    queueMicrotask(() => host.querySelector("button")?.focus());
  };
}
