import { afterEach, expect, it, vi } from "vitest";
import { DOMParser } from "prosemirror-model";
import { Autosave } from "./autosave";
import { readDoc, safeURL, sanitize, schema, serialize } from "./model";
import { commandBytes, History, historyFor } from "../canvas/history";
import { copy, copies } from "../canvas/commands";
import type { Shape } from "../canvas/geometry";

function card(text: string, revision = 0) {
  return serialize(
    readDoc({ text, title: "Title", revision }),
    "Café",
    revision,
  );
}
const shape: Shape = {
  id: "id",
  item: "b".repeat(32),
  x: 1,
  y: 2,
  width: 240,
  height: 156,
  z: 0,
  style: 2,
  revision: 0,
};
it("upgrades multiline legacy text and truncates previews by Unicode scalar", () => {
  const text = "風\n\n" + "🌊".repeat(4000),
    c = card(text);
  expect(c.text).toBe("風\n\n" + "🌊".repeat(317));
  expect(readDoc(c).toJSON()).toEqual(c.document);
  expect(readDoc(c).textContent).toBe(text.replaceAll("\n", ""));
  expect(() => readDoc({ ...c, document: undefined })).toThrow();
  expect(() => card("🪴".repeat(41000))).toThrow(/160 KiB/);
  expect(() => serialize(readDoc(), "🌱".repeat(65), 1)).toThrow(/title/);
});
it("filters markup and accepts only safe schema links and formatting", () => {
  const root = document.createElement("div");
  root.innerHTML = sanitize(
    '<p data-align="right" onclick="x()"><b>Yes</b><img src="https://example.test"><script>x()</script><a href="file:///private">no</a><span data-tone="blue"><a href="https://example.test">ok</a></span></p>',
  );
  expect(root.querySelector("img,script,[onclick]")).toBeNull();
  const doc = DOMParser.fromSchema(schema).parse(root);
  expect(doc.textContent).toBe("Yesnook");
  expect(readDoc(serialize(doc, "Demo", 1)).eq(doc)).toBe(true);
  expect(doc.firstChild!.lastChild!.marks.map((m) => m.type.name)).toEqual([
    "color",
    "link",
  ]);
  expect(doc.firstChild!.child(1).marks).toHaveLength(0);
  for (const raw of [
    "file:///p",
    "javascript:x",
    "https://me:pwd@example.test",
    "https://a\\b",
    "data:text/html,x",
    "//host",
  ])
    expect(safeURL(raw)).toBeUndefined();
});
afterEach(() => vi.useRealTimers());
it("bounds continuous edits, pauses IME and cancels timers on unmount", async () => {
  vi.useFakeTimers();
  const persist = vi.fn(async () => {});
  const a = new Autosave(persist, () => {});
  for (let i = 0; i < 6; i++) {
    a.change();
    await vi.advanceTimersByTimeAsync(500);
  }
  expect(persist).toHaveBeenCalledTimes(1);
  a.composition(true);
  a.change();
  await vi.advanceTimersByTimeAsync(4000);
  expect(await a.flush()).toBe(false);
  a.composition(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(persist).toHaveBeenCalledTimes(2);
  a.change();
  a.dispose();
  await vi.runAllTimersAsync();
  expect(persist).toHaveBeenCalledTimes(2);
});
it("serializes writes and retains later input on revision failure until explicit recovery", async () => {
  vi.useFakeTimers();
  let complete!: () => void;
  const writer = vi
    .fn<(copy: boolean) => Promise<void>>(async () => {})
    .mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          complete = r;
        }),
    )
    .mockRejectedValueOnce("conflict");
  const report = vi.fn();
  const a = new Autosave(writer, report);
  a.change();
  await vi.advanceTimersByTimeAsync(650);
  a.change();
  const done = a.flush();
  expect(writer).toHaveBeenCalledTimes(1);
  complete();
  expect(await done).toBe(false);
  expect(a.dirty).toBe(true);
  expect(report).toHaveBeenLastCalledWith("Save failed", "conflict");
  a.change();
  await vi.advanceTimersByTimeAsync(5000);
  expect(writer).toHaveBeenCalledTimes(2);
  expect(await a.flush(true)).toBe(true);
  expect(a.dirty).toBe(false);
  expect(writer).toHaveBeenLastCalledWith(true);
});
it("retains one reversible session, counts UTF-8 and strips documents from geometry", async () => {
  const h = new History(),
    session = Symbol();
  const one = { ...shape, revision: 1, card: card("🌊", 1) };
  const two = { ...one, card: card("🍃", 1) };
  const submit = vi.fn(async () => {});
  const a = await h.apply(
    { before: [one], after: [two], content: true, session },
    submit,
  );
  expect(a!.next[0]!.card!.document).toBeUndefined();
  const saved = h.past[0]!.after[0]!;
  await h.apply(
    {
      before: [saved],
      after: [{ ...saved, card: card("海", 2) }],
      content: true,
      session,
    },
    submit,
  );
  expect(h.past).toHaveLength(1);
  const { time, bytes, ...entry } = h.past[0]!;
  expect(time).toBeGreaterThanOrEqual(0);
  expect(bytes).toBe(new TextEncoder().encode(JSON.stringify(entry)).length);
  expect(commandBytes(entry)).toBe(bytes);
  await h.apply("undo", async ([e]) => {
    expect(e!.card).toEqual({ ...one.card, revision: 3 });
  });
  const redo = await h.apply("redo", async ([e]) => {
    expect(e!.card).toEqual(card("海", 4));
  });
  await h.apply(
    { before: redo!.next, after: redo!.next.map((p) => ({ ...p, x: 55 })) },
    async ([e]) => {
      expect(e!.card).toBeUndefined();
      expect(e!.item_revision).toBe(5);
    },
  );
  const clone = copies(copy("work", entry.after), 5)[0]!;
  expect(clone.item).not.toBe(one.item);
  expect(clone.card!.document).toEqual(card("海").document);
  expect(() => copy("work", redo!.next)).toThrow(/incomplete/);
});
it("invalidates another board's stale item history after successful shared edits only", async () => {
  const first = historyFor("first"),
    other = historyFor("second");
  const p = { ...shape, revision: 1, card: card("before", 1) };
  await first.apply({ before: [p], after: [{ ...p, x: 33 }] }, async () => {});
  const edit = {
    before: [p],
    after: [{ ...p, card: card("after", 1) }],
    content: true,
  };
  await expect(
    other.apply(edit, async () => {
      throw "conflict";
    }),
  ).rejects.toBe("conflict");
  expect(historyFor("first")).toBe(first);
  await other.apply(edit, async () => {});
  expect(historyFor("first")).not.toBe(first);
});
