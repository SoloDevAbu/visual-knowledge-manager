import { expect, it, vi } from "vitest";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { boardData } from "../data/canvas";
import { newId } from "../data/storage";
import { origin, world, screen, type Shape } from "./geometry";
import { Scene, WindowLoader } from "./scene";
import { History } from "./history";
import {
  arrange,
  bounds,
  handles,
  resize,
  snap,
  translate,
} from "./transforms";
import {
  collect,
  copies,
  copy,
  currentClip,
  edge,
  layer,
  remember,
} from "./commands";
function card(x = 0, z = 1): Shape {
  return {
    x,
    y: 0,
    z,
    width: 200,
    height: 100,
    id: newId(),
    item: newId(),
    revision: 1,
    style: 2,
    color: 1,
    card: { title: "Title", text: "Body", revision: 1 },
  };
}
const area = { left: -1000, right: 1000, top: -300, bottom: 300 };
const data = () => boardData({ workspace: newId(), board: newId() }, false);
it("replaces and removes indexed hits, including overlapping and transformed cards", () => {
  const s = new Scene();
  s.reset(area);
  const a = card(),
    b = card(40, 4);
  s.add(b);
  s.add(a);
  for (const zoom of [0.25, 1, 8]) {
    const camera = { ...origin, zoom, x: -30, y: 10 };
    const size = { width: 640, height: 480 };
    const p = world(camera, size, screen(camera, size, { x: 61, y: 25 }));
    expect(s.hit(p.x, p.y)).toEqual(b);
  }
  s.add({ ...b, x: 450 });
  expect(s.hit(61, 25)).toEqual(a);
  expect(s.hit(490, 25)?.id).toEqual(b.id);
  s.remove(b.id);
  expect(s.hit(490, 25)).toBeUndefined();
});
it("prevents an old page from resurrecting a deleted placement", async () => {
  const p = card();
  let resolve!: (rows: Shape[]) => void;
  const loader = new WindowLoader(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
    () => {},
    () => {
      throw Error();
    },
  );
  loader.update(area, area);
  loader.patch([p.id], []);
  resolve([p]);
  await Promise.resolve();
  expect(loader.scene.size).toBe(0);
  loader.dispose();
});
it("scales grouped geometry about the opposite edge for all eight handles", () => {
  const a = card(),
    b = card(300),
    rows = [a, b],
    r = bounds(rows);
  for (const key of Object.keys(handles(r))) {
    const scaled = resize(
      rows,
      r,
      key,
      key.includes("w") ? -100 : 100,
      key.includes("n") ? -50 : 50,
      true,
    );
    expect(scaled[0]!.width / scaled[0]!.height).toBeCloseTo(2);
    expect(scaled[1]!.x - scaled[0]!.x).toBeCloseTo(scaled[0]!.width * 1.5);
    if (key.includes("w")) expect(bounds(scaled).right).toBeCloseTo(r.right);
    if (key.includes("s")) expect(bounds(scaled).top).toBeCloseTo(r.top);
  }
  const small = resize(rows, r, "se", -1000, -1000, false)[0]!;
  expect(small.width).toBe(96);
  expect(small.height).toBeGreaterThanOrEqual(56);
  expect(small.height).toBeCloseTo(56, 10);
});
it("keeps snap tolerance in screen pixels and preserves group spacing on distribution", () => {
  const r = bounds([card()]);
  for (const zoom of [0.5, 1, 4]) {
    const near = [card(300)];
    expect(
      snap(r, { x: 100 - 5 / zoom, y: 0 }, "", near, zoom, false).x,
    ).toBeCloseTo(100);
    expect(
      snap(r, { x: 100 - 7 / zoom, y: 0 }, "", near, zoom, false).guides.x,
    ).toBeUndefined();
  }
  expect(snap(r, { x: 26, y: 17 }, "", [], 1, true)).toMatchObject({
    x: 24,
    y: 24,
  });
  const rows = [
    { ...card(0), cluster: "u" },
    { ...card(210), cluster: "u" },
    card(480),
    card(900),
  ];
  expect(arrange(rows, "horizontal").map((p) => p.x)).toEqual([
    0, 210, 555, 900,
  ]);
  expect(arrange(rows, "left").map((p) => p.x)).toEqual([0, 210, 0, 0]);
});
it("isolates the clipboard, remaps groups, and rejects oversized copies", () => {
  const rows = [
    { ...card(200, 4), cluster: "a" },
    { ...card(10), cluster: "a" },
  ];
  remember(copy("one", rows));
  expect(() => currentClip("two")).toThrow();
  const pasted = copies(currentClip("one"), 5);
  expect(pasted.map((p) => p.x)).toEqual([34, 224]);
  expect(pasted[0]?.cluster).toBe(pasted[1]?.cluster);
  expect(pasted[0]?.cluster).not.toBe("a");
  expect(pasted[0]?.item).not.toBe(rows[1]?.item);
  expect(() =>
    copy(
      "one",
      Array.from({ length: 1000 }, () => card()),
    ),
  ).toThrow("200 KiB");
});
it("rejects incomplete selection, handles tied z slots and refuses integer overflow", async () => {
  const source = data();
  source.stack = async () => Array.from({ length: 100 }, () => card());
  await expect(collect(source, () => true)).rejects.toThrow("12,000");
  const a = { ...card(), id: "a" },
    b = { ...card(), id: "b" };
  source.stack = async (q) => (q.after ? [b] : [b, a]);
  expect(
    (await layer(source, [a], "forward", () => true)).after.map((p) => p.id),
  ).toEqual(["b", "a"]);
  source.stack = async () => [card(0, 2147483647)];
  await expect(edge(source, 1)).rejects.toThrow("limit");
});
it("coalesces nudges, keeps failed undo retryable and bounds branching history", async () => {
  const h = new History(),
    db = data();
  const initial = {
    ...card(),
    revision: 0,
    card: { title: "A", text: "", revision: 0 },
  };
  let p = (await h.apply({ before: [], after: [initial] }, db.submit))!
    .next[0]!;
  for (let i = 0; i < 5; i++)
    p = (await h.apply(
      { before: [p], after: translate([p], 1, 0), nudge: true },
      db.submit,
    ))!.next[0]!;
  expect(h.past).toHaveLength(2);
  await expect(
    h.apply("undo", async () => {
      throw "conflict";
    }),
  ).rejects.toBe("conflict");
  expect(h.past).toHaveLength(2);
  expect(h.future).toHaveLength(0);
  p = (await h.apply("undo", db.submit))!.next[0]!;
  expect(p.x).toBe(0);
  for (let i = 0; i < 105; i++)
    p = (await h.apply(
      { before: [p], after: translate([p], 1, 0) },
      db.submit,
    ))!.next[0]!;
  expect(h.past).toHaveLength(100);
  expect(h.future).toHaveLength(0);
  expect(p.card?.revision).toBe(1);
});
it("orders reopening after pending edit chunks without leaking them to another board", async () => {
  let done!: () => void;
  const wait = new Promise<void>((resolve) => {
    done = resolve;
  });
  const calls: string[] = [];
  vi.stubGlobal("isTauri", true);
  mockIPC(async (_, args) => {
    const { op, target, gesture } = JSON.parse(
      (args as { request: string }).request,
    );
    calls.push(op + target.board);
    if (op === "edit") {
      expect(gesture.edits.length).toBeLessThanOrEqual(50);
      await wait;
    }
    return origin;
  });
  try {
    const a = boardData({ workspace: "w", board: "a" }, true),
      b = boardData({ workspace: "w", board: "b" }, true);
    const task = a.submit(
      Array.from({ length: 101 }, () => ({ ...card(), remove: true })),
      [],
    );
    const reads = [b.read(), a.read()];
    await vi.waitFor(() => expect(calls).toEqual(["edita"]));
    done();
    await Promise.all([task, ...reads]);
    expect(calls).toEqual(["edita", "edita", "edita", "camerab", "cameraa"]);
  } finally {
    clearMocks();
    vi.unstubAllGlobals();
  }
});
