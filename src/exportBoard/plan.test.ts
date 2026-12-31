import { expect, it } from "vitest";
import { fileName } from "./encode";
import { crop, defaults, plan, type SceneInfo } from "./plan";
const info: SceneInfo = {
  board: { left: -3580, top: -900, right: 540, bottom: 740 },
  selected: { left: -220, top: 120, right: -120, bottom: 180 },
  frames: [
    { id: "F", item: "i", x: -500, y: -400, width: 220, height: 180, z: 8 },
    { id: "G", item: "j", x: 320, y: 560, width: 220, height: 180, z: 3 },
  ],
};
const opts = defaults(info, false);
it("distinguishes negative selections from the whole board, scales padding and clips tile edges", () => {
  const [board] = plan(info, { ...opts, padding: 0 });
  expect(board).toMatchObject({ width: 4120, height: 1640, x: -3580, y: -900 });
  const [single] = plan(info, {
    ...opts,
    scope: "selection",
    scale: 2,
    padding: 4,
  });
  expect(single).toMatchObject({ width: 216, height: 136, x: -224, y: 116 });
  expect(crop(single!, 0, 0, 52, 80)).toEqual({
    left: -220,
    right: -198,
    top: 120,
    bottom: 156,
  });
  expect(crop(single!, 0, 0, 6, 6)).toBeUndefined();
  expect(
    plan(info, {
      ...opts,
      scope: "region",
      region: info.selected!,
      scale: 2,
      padding: 4,
    }),
  ).toEqual([single]);
});
it("produces contiguous poster pages, applies orientation and respects ordered presentation frames", () => {
  const pages = plan(info, {
    ...opts,
    format: "pdf",
    paper: "Letter",
    landscape: false,
    poster: true,
    padding: 0,
  });
  expect(pages).toHaveLength(12);
  expect(pages[0]!.paper).toEqual({ width: 612, height: 792 });
  expect(pages[0]!.clip.right).toBeCloseTo(pages[1]!.clip.left);
  expect(pages[0]!.clip.bottom).toBeCloseTo(pages[6]!.clip.top);
  expect(pages.at(-1)!.clip).toMatchObject({ right: 540, bottom: 740 });
  const slides = plan(info, {
    ...opts,
    scope: "presentation",
    poster: true,
    format: "pdf",
  });
  expect(slides.map((s) => s.clip.left)).toEqual([-500, 320]);
  expect(plan(info, { ...opts, scope: "frame", frame: "G" })[0]?.clip).toEqual(
    slides[1]?.clip,
  );
});
it("rejects invalid or oversized areas before creating a surface", () => {
  expect(() =>
    plan(info, {
      ...opts,
      scope: "region",
      region: { ...info.board, right: NaN },
    }),
  ).toThrow(/positive/);
  expect(() => plan(info, { ...opts, scale: 8 })).toThrow(/128 MP/);
  expect(() => plan(info, { ...opts, format: "pdf", scale: 8 })).toThrow(
    /40 MP/,
  );
  expect(() =>
    plan({ ...info, selected: undefined }, { ...opts, scope: "selection" }),
  ).toThrow(/area/);
  expect(() =>
    plan(
      { ...info, frames: Array(101).fill(info.frames[0]) },
      { ...opts, scope: "presentation", format: "pdf", scale: 0.1 },
    ),
  ).toThrow(/100 pages/);
});
it("suggests portable filenames and the correct extension", () => {
  expect(fileName("  .../A:B/C ", "jpeg")).toBe("_A_B_C.jpg");
  expect(fileName("COM1", "png")).toBe("Board.png");
  expect(fileName("山と海 👋", "pdf")).toBe("山と海 👋.pdf");
  expect(
    new TextEncoder().encode(fileName("🌐".repeat(256), "pdf")).length,
  ).toBeLessThan(240);
});
