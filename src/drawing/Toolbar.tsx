import { createRoot } from "react-dom/client";
import { useState } from "react";
import {
  Hand,
  PenTool,
  Pencil,
  Highlighter,
  Eraser,
  Shapes,
  StickyNote,
  PanelsTopLeft,
  SlidersHorizontal,
  RectangleHorizontal,
  Circle,
  Triangle,
  Diamond,
  MoveUpRight,
  Minus,
  SquareRoundCorner,
  type LucideIcon,
} from "lucide-react";
import type { Advanced } from "../canvas/advanced";
import { storageMessage } from "../data/storage";
import {
  clearVectors,
  defaults,
  freehand,
  type Vector,
  type Kind,
} from "./vector";
import { gestures, names, type Tool } from "./gesture";
import "./toolbar.css";
const pens: [Tool, LucideIcon, string][] = [
  ["hand", Hand, "H"],
  ["pen", PenTool, "P"],
  ["pencil", Pencil, "B"],
  ["highlighter", Highlighter, "M"],
  ["erase", Eraser, "E"],
];
const figures: [Kind, LucideIcon][] = [
  ["rect", RectangleHorizontal],
  ["round", SquareRoundCorner],
  ["ellipse", Circle],
  ["circle", Circle],
  ["diamond", Diamond],
  ["triangle", Triangle],
  ["line", Minus],
  ["arrow", MoveUpRight],
];
const recent: string[] = [];
function Style({
  initial,
  apply,
}: {
  initial: Vector;
  apply: (v: Vector) => void;
}) {
  const [v, change] = useState(initial);
  const fill = !freehand(v.kind) && v.kind !== "arrow" && v.kind !== "line";
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        apply(v);
      }}
    >
      <strong>{names[v.kind]} style</strong>
      <label>
        Color{" "}
        <input
          type="color"
          value={v.color}
          onChange={(e) => change({ ...v, color: e.target.value })}
        />
      </label>
      {recent.length > 0 && (
        <div className="draw-colors">
          {recent.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={"Recent color " + color}
              style={{ backgroundColor: color }}
              onClick={() => change({ ...v, color })}
            />
          ))}
        </div>
      )}
      {fill && (
        <>
          <label>
            Fill{" "}
            <input
              type="color"
              value={v.fill === "none" ? "#ffffff" : v.fill}
              onChange={(e) => change({ ...v, fill: e.target.value })}
            />
          </label>
          <label>
            Transparent fill
            <input
              type="checkbox"
              checked={v.fill === "none"}
              onChange={(e) =>
                change({ ...v, fill: e.target.checked ? "none" : "#ffffff" })
              }
            />
          </label>
        </>
      )}
      <label>
        Width
        <input
          type="number"
          min="1"
          max="48"
          required
          value={v.width || ""}
          onChange={(e) => change({ ...v, width: +e.target.value })}
        />
      </label>
      <label>
        Opacity (%)
        <input
          type="number"
          min="1"
          max="100"
          required
          value={v.opacity || ""}
          onChange={(e) => change({ ...v, opacity: +e.target.value })}
        />
      </label>
      {!freehand(v.kind) && (
        <label>
          Line style
          <select
            value={v.dash}
            onChange={(e) =>
              change({ ...v, dash: +e.target.value as Vector["dash"] })
            }
          >
            <option value="0">Solid</option>
            <option value="1">Dashed</option>
            <option value="2">Dotted</option>
          </select>
        </label>
      )}
      <label>
        Rotation (°)
        <input
          type="number"
          min="0"
          max="359"
          required
          value={v.angle}
          onChange={(e) => change({ ...v, angle: +e.target.value })}
        />
      </label>
      <button className="primary">Apply style</button>
    </form>
  );
}
export function install(port: Advanced) {
  const { surface, signal } = port,
    host = surface.parentElement!;
  const el = document.createElement("div");
  el.className = "draw-dock";
  host.append(el);
  const root = createRoot(el);
  let tool: Tool = "select",
    panel: "shapes" | "style" | undefined,
    message = "";
  const styles = new Map<Kind, Vector>();
  function current() {
    if (tool === "select")
      return port.selection().length === 1
        ? port.selection()[0]?.vector
        : undefined;
    if (tool !== "hand" && tool !== "erase")
      return styles.get(tool) ?? defaults(tool);
  }
  function report(e: unknown) {
    message =
      e instanceof Error ? e.message : e === "" ? "" : storageMessage(e);
    render();
  }
  const stop = gestures(
    port,
    () => tool,
    () => current() ?? defaults("pen"),
    (kind) => {
      if (!freehand(kind)) choose("select");
      else port.select([]);
    },
    report,
  );
  function choose(next: Tool, focus = true) {
    stop();
    tool = next;
    panel = undefined;
    message = "";
    if (next !== "select") port.select([]);
    if (next === "hand") surface.dataset.hand = "true";
    else delete surface.dataset.hand;
    surface.dataset.tool = next;
    host
      .querySelector('.edit-bar [title="Select"]')
      ?.setAttribute("aria-pressed", String(next === "select"));
    if (focus) surface.focus({ preventScroll: true });
    render();
  }
  function style(v: Vector) {
    if (!port.ready()) return;
    const i = recent.indexOf(v.color);
    if (i >= 0) recent.splice(i, 1);
    recent.unshift(v.color);
    recent.length = Math.min(6, recent.length);
    if (tool === "select") {
      const p = port.selection()[0];
      if (!p?.vector || p.org?.locked) {
        report(Error("Unlock this element to style it."));
        return;
      }
      void port
        .commit({ before: [p], after: [{ ...p, vector: v }] })
        .catch(report);
    } else styles.set(v.kind, v);
    panel = undefined;
    render();
    surface.focus({ preventScroll: true });
  }
  function show(value: typeof panel) {
    panel = panel === value ? undefined : value;
    message = "";
    render();
  }
  function render() {
    if (signal.aborted) return;
    const v = current();
    const title = "Frames and layouts";
    const button = (key: Tool, Icon: LucideIcon, hint: string) => (
      <button
        type="button"
        title={names[key] + " (" + hint + ")"}
        data-command={key}
        aria-label={names[key]}
        aria-pressed={tool === key}
        key={key}
        onClick={() => choose(tool === key ? "select" : key)}
      >
        <Icon />
      </button>
    );
    root.render(
      <>
        <div className="draw-rail" role="group" aria-label="Drawing tools">
          {pens.map(([kind, icon, shortcut]) => button(kind, icon, shortcut))}
          <i />
          <button
            title="Shapes (R)"
            data-command="shapes"
            aria-label="Shapes"
            aria-expanded={panel === "shapes"}
            aria-pressed={figures.some(([k]) => k === tool)}
            onClick={() => show("shapes")}
          >
            <Shapes />
          </button>
          {button("sticky", StickyNote, "S")}
          <button
            title={title}
            data-command="organize"
            aria-label={title}
            onClick={() => {
              choose("select");
              port.organize();
            }}
          >
            <PanelsTopLeft />
          </button>
          {v && (
            <button
              title="Drawing style"
              aria-label="Drawing style"
              aria-expanded={panel === "style"}
              onClick={() => show("style")}
            >
              <SlidersHorizontal style={{ color: v.color }} />
            </button>
          )}
        </div>
        {panel && (
          <div className="draw-panel" role="group" aria-label="Tool options">
            {panel === "shapes" ? (
              <>
                {figures.map(([kind, Icon]) => (
                  <button
                    key={kind}
                    aria-pressed={tool === kind}
                    onClick={() => choose(kind)}
                  >
                    <Icon
                      style={
                        kind === "ellipse"
                          ? { transform: "scaleY(.7)" }
                          : undefined
                      }
                    />
                    {names[kind]}
                  </button>
                ))}
                <small>
                  Arrows are drawings. Use Connections to link cards.
                </small>
              </>
            ) : (
              v && <Style key={v.kind} initial={v} apply={style} />
            )}
          </div>
        )}
        {message && (
          <div className="draw-warning" role="alert" onClick={() => report("")}>
            {message}
          </div>
        )}
      </>,
    );
  }
  const options = { capture: true, signal };
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (!(e.target instanceof Element) || el.contains(e.target)) return;
      if (e.target.closest(".edit-bar,.wire-menu,.wire-dot"))
        choose("select", false);
      else if (panel) show(undefined);
    },
    options,
  );
  window.addEventListener(
    "click",
    (e) => {
      if (
        e.detail === 0 &&
        e.target instanceof Element &&
        e.target.closest(".edit-bar,.wire-menu")
      )
        choose("select", false);
    },
    options,
  );
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing || e.altKey || e.metaKey || e.ctrlKey || !port.ready())
        return;
      if (e.key === "Escape" && el.contains(e.target as Node)) {
        e.preventDefault();
        choose("select");
        return;
      }
      if (e.target !== surface) return;
      const key = e.key.toLowerCase();
      const next =
        pens.find(([, , hint]) => key === hint.toLowerCase())?.[0] ??
        (key === "r"
          ? "rect"
          : key === "s"
            ? "sticky"
            : key === "v" || (key === "escape" && tool !== "select")
              ? "select"
              : undefined);
      if (next) {
        e.preventDefault();
        e.stopImmediatePropagation();
        choose(next);
      }
    },
    options,
  );
  port.onTools = render;
  signal.addEventListener(
    "abort",
    () => {
      delete port.onTools;
      root.unmount();
      el.remove();
      clearVectors();
      delete surface.dataset.hand;
      delete surface.dataset.tool;
    },
    { once: true },
  );
  render();
}
