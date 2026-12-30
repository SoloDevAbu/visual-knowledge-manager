import { expect, it } from "vitest";
import { point } from "./geometry";
import { Book } from "./book";
import { defaults } from "../drawing/vector";
it("normalizes all four orientations including shifted and scaled bounds", () => {
  const base = { x: 40, y: 60, width: 100, height: 60 };
  const position = { x: 200, y: 400 };
  expect(point(base, 0, 60, 100)).toEqual(position);
  expect(point({ ...base, width: 120, height: 200 }, 90, 80, 100)).toEqual(
    position,
  );
  expect(point(base, 180, 120, 80)).toEqual(position);
  expect(point({ ...base, width: 60, height: 100 }, 270, 80, 140)).toEqual(
    position,
  );
});
it("does not advance annotation history on conflict and reclaims invisible layers", async () => {
  let failure = false;
  const book = new Book({
    read: async () => ({ revision: 0, rows: [], more: false }),
    write: async (_e, _m, v) => {
      if (failure) throw "conflict";
      return v + 1;
    },
  });
  const close = book.observe(1);
  await Promise.resolve();
  for (let i = 0; i < 100; i++)
    await book.commit({
      page: 1,
      id: String(i),
      before: null,
      after: {
        rect: { x: 0, y: 1, width: 50, height: 38 },
        text: "",
        vector: defaults("rect"),
        stamp: i,
      },
    });
  expect(book.past.length).toBe(80);
  close();
  expect(book.pages.size).toBe(0);
  failure = true;
  await book.commit("undo");
  expect(book.past.length).toBe(80);
  expect(book.future.length).toBe(0);
  expect(book.error).toMatch(/changed/);
});
