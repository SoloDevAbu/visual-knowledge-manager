import { render } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import type { Source } from "../native/preview";
import { Pixels } from "./Photo";
vi.mock("../native/preview", () => ({
  read: async () => {
    throw Error("Unavailable");
  },
}));
it("releases an interrupted raster even while the error remains visible", async () => {
  const context = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(null);
  try {
    const { container, findByRole, unmount } = render(
      <Pixels source={{ image: { width: 4096, height: 2048 } } as Source} />,
    );
    const canvas = container.querySelector("canvas")!;
    await findByRole("alert");
    expect(canvas.width + canvas.height).toBe(0);
    unmount();
  } finally {
    context.mockRestore();
  }
});
