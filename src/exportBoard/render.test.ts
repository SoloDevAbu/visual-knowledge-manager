import { expect, it, vi } from "vitest";
import type { Page } from "../canvas/geometry";
import { source } from "./render";
import { defaults, plan } from "./plan";
const viewport = vi.hoisted(() =>
  vi.fn<
    (q: Page) => Promise<
      {
        id: string;
        item: string;
        z: number;
        x: number;
        y: number;
        width: number;
        height: number;
      }[]
    >
  >(),
);
vi.mock("../data/canvas", () => ({ boardData: () => ({ viewport }) }));
vi.mock("../native/graph", () => ({ graph: () => async () => [] }));
it("streams beyond the 12,000-item scene cap, paints back-to-front and aborts before requesting another page", async () => {
  const count = 12305,
    painted: number[] = [];
  viewport.mockImplementation(async ({ after, limit }) => {
    const end = after?.[0] ?? count;
    return Array.from({ length: Math.min(end, limit) }, (_, index) => {
      const z = end - index - 1;
      return {
        id: String(z),
        item: String(z),
        z,
        x: z / 1000,
        y: 0,
        width: 2,
        height: 2,
      };
    });
  });
  const info = {
    board: { left: 0, top: 0, right: 20, bottom: 20 },
    frames: [],
  };
  const o = { ...defaults(info, false), transparent: true, padding: 0 };
  const frame = plan(info, o)[0]!;
  const data = source({ workspace: "a", board: "b" }, []);
  const ctx = {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    fillRect: (x: number) => painted.push(Math.round(x * 1000)),
    restore: vi.fn(),
  };
  const canvas = {
    width: 20,
    height: 20,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
  const controller = new AbortController();
  const render = () => data.render(canvas, frame, o, frame, controller.signal);
  await render();
  expect(painted).toEqual(Array.from({ length: count }, (_, i) => i));
  expect(viewport).toHaveBeenCalledTimes(247);
  viewport.mockImplementationOnce(async () => {
    controller.abort();
    return [];
  });
  await render();
  await expect(render()).rejects.toMatchObject({ name: "AbortError" });
  expect(viewport).toHaveBeenCalledTimes(248);
});
