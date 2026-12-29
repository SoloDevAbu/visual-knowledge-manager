import { expect, it } from "vitest";
import { route } from "./paths";
import { History } from "../canvas/history";
const box = { id: "p", item: "i", x: 0, y: 0, width: 100, height: 80, z: 1 };
it("clips paths to moving and resized boundaries, including vertical elbows", () => {
  const other = { ...box, x: 400 };
  expect(route(box, other, 0)).toEqual([
    { x: 100, y: 40 },
    { x: 400, y: 40 },
  ]);
  expect(route({ ...box, x: 10, width: 180 }, other, 0)[0]?.x).toBe(190);
  expect(route(box, other, 1)[1]?.y).toBeLessThan(0);
  expect(route(box, { ...other, x: 100, y: 400 }, 2)).toEqual([
    { x: 50, y: 80 },
    { x: 50, y: 240 },
    { x: 150, y: 240 },
    { x: 150, y: 400 },
  ]);
  for (const p of route(box, box, 1))
    expect(Number.isFinite(p.x + p.y)).toBe(true);
});
it("rebases only committed wire changes across undo, conflict and redo", async () => {
  const history = new History();
  let current = 0,
    fail = false;
  const command = (revision: number) => ({
    before: [],
    after: [],
    effect: {
      key: "wire",
      revision,
      async run(undo: boolean, expected: number) {
        if (fail || expected !== current) throw "conflict";
        current = undo && revision === 0 ? 0 : current + 1;
        return current;
      },
    },
  });
  const submit = async () => {
    throw Error("unexpected geometry mutation");
  };
  await history.apply(command(0), submit);
  await history.apply(command(1), submit);
  fail = true;
  await expect(history.apply("undo", submit)).rejects.toBe("conflict");
  expect(history.past).toHaveLength(2);
  fail = false;
  for (const op of ["undo", "undo", "redo", "redo"] as const)
    await history.apply(op, submit);
  expect(current).toBe(2);
  expect(history.future).toHaveLength(0);
});
