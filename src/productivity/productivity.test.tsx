import { expect, test, vi } from "vitest";
import {
  matches,
  combination,
  conflict,
  ignored,
  globalDefault,
} from "./registry";
import { Timeline, visit } from "./history";

test("fuzzy matching respects availability, pinned commands and recency", () => {
  const actions = [
    { id: "note", label: "New note", run: vi.fn() },
    { id: "board", label: "New board", run: vi.fn() },
    { id: "off", label: "Hidden" },
  ];
  expect(matches(actions, "nnt", [], [])).toEqual([actions[0]]);
  expect(matches(actions, "", ["board"], ["note"])).toEqual([
    actions[1],
    actions[0],
  ]);
  expect(matches(actions, "", [], ["board"])[0]?.id).toBe("board");
});
test("system, canvas, IME, dialogs and text input take priority", () => {
  const actions = [{ id: "find", label: "Search", shortcut: "Mod+K" }];
  for (const key of ["Mod+K", "Mod+Shift+Z", "Mod+V", "Mod+Q", globalDefault])
    expect(conflict(key, "note", actions, {}, globalDefault)).toBeTruthy();
  expect(conflict("Mod+K", "note", actions, { find: "" }, globalDefault)).toBe(
    "",
  );
  expect(
    conflict("Mod+Shift+P", "global", actions, { find: "Mod+Shift+P" }, ""),
  ).toContain("Search");
  expect(
    combination(
      new KeyboardEvent("keydown", { metaKey: true, shiftKey: true, key: "P" }),
    ),
  ).toBe("Mod+Shift+P");
  expect(
    combination(
      new KeyboardEvent("keydown", {
        ctrlKey: true,
        key: "k",
        isComposing: true,
      }),
    ),
  ).toBe("");
  const input = document.createElement("textarea");
  const key = new KeyboardEvent("keydown", { ctrlKey: true, key: "k" });
  input.dispatchEvent(key);
  expect(ignored(key)).toBe(true);
  const dialog = document.createElement("dialog");
  dialog.open = true;
  document.body.append(dialog);
  expect(ignored(new KeyboardEvent("keydown"))).toBe(true);
  dialog.remove();
});
test("tab references and back stack stay bounded and released engines are never read", () => {
  const t = new Timeline();
  const target = { kind: "board" as const, workspace: "w", id: "b" };
  const controller = new AbortController();
  const camera = { x: 2, y: 0, zoom: 2, grid: true, revision: 4 };
  const read = vi.fn(() => camera);
  t.attach(target, read, vi.fn(), controller.signal);
  controller.abort();
  t.enter({ ...target, id: "c" });
  t.travel(0);
  const move = vi.fn();
  t.attach(target, read, move, new AbortController().signal);
  expect(move).toHaveBeenCalledWith(camera);
  expect(read).toHaveBeenCalledTimes(1);
  t.enter({ ...target, id: "d" });
  expect(t.stops.map((s) => s.id)).toEqual(["b", "d"]);
  let tabs = visit([], { ...target, title: "Lab" });
  for (let i = 0; i < 500; i++) {
    t.enter({ ...target, id: String(i) });
    tabs = visit(tabs, { workspace: "w", id: String(i), title: "tmp" });
  }
  expect(t.stops).toHaveLength(64);
  expect(tabs).toHaveLength(24);
  expect(visit(tabs, tabs[0]!)).toBe(tabs);
});
test("same-board jumps can return to an earlier camera without remounting", () => {
  const timeline = new Timeline();
  let camera = { x: 20, y: 0, zoom: 1, grid: true, revision: 0 };
  timeline.attach(
    { workspace: "w", id: "b", kind: "board" },
    () => camera,
    (next) => {
      camera = next;
    },
    new AbortController().signal,
  );
  timeline.beforeFocus();
  camera = { ...camera, x: 900 };
  timeline.travel(0);
  expect(camera.x).toBe(20);
  timeline.travel(1);
  expect(camera.x).toBe(900);
});
test("remount after a camera conflict uses acknowledged storage", () => {
  const history = new Timeline();
  const current = { workspace: "w", kind: "board" as const, id: "a" };
  const read = () => ({ x: 0, y: 0, zoom: 1.25, grid: true, revision: 2 });
  const move = vi.fn();
  const old = new AbortController();
  history.attach(current, read, move, old.signal);
  old.abort();
  history.attach(current, read, move, new AbortController().signal);
  expect(move).not.toHaveBeenCalled();
});

test("template changes refresh only mounted board resources and fit the destination", () => {
  const timeline = new Timeline();
  const session = new AbortController();
  const surface = document.createElement("div");
  const reload = vi.fn();
  const fit = vi.fn();
  timeline.mountBoard(
    { workspace: "w", board: "b" },
    surface,
    () => ({ x: 0, y: 0, zoom: 1, grid: true, revision: 1 }),
    vi.fn(),
    reload,
    fit,
    session.signal,
  );
  const applied = (target: string) =>
    window.dispatchEvent(
      new CustomEvent("inbox-changed", { detail: { fit: target } }),
    );
  applied("other");
  expect(fit).not.toHaveBeenCalled();
  applied("b");
  expect(surface.dataset.edits).toBe("2");
  expect(fit).toHaveBeenCalledTimes(1);
  session.abort();
  applied("b");
  expect(reload).toHaveBeenCalledTimes(2);
  expect(fit).toHaveBeenCalledTimes(1);
});
