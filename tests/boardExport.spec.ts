import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
async function setup(p: Page) {
  await p.goto("/");
  await p.getByRole("textbox").fill("Expedition");
  await button(p, "Create workspace").click();
  await button(p, "New board").click();
  const title = p.getByRole("dialog").getByRole("textbox");
  await title.fill("Coastal fieldwork");
  await title.press("Enter");
  await button(p, "Frames and layouts").waitFor();
  return p.locator(".surface");
}
async function note(p: Page, x: number, title: string) {
  await p.locator(".surface").dblclick({ position: { x, y: 210 } });
  await p.getByLabel("Title", { exact: true }).fill(title);
  await p.getByLabel("Card text").fill("Banc de sable · 海岸");
  await button(p, "Add card").click();
  await expect(p.getByRole("dialog")).toHaveCount(0);
}
async function frame(p: Page, name: string) {
  await button(p, "Frames and layouts").click();
  await p.getByLabel("Container name").fill(name);
  await button(p, "Wrap selection").click();
  await expect(p.getByRole("dialog")).toHaveCount(0);
}
async function download(p: Page, format: string) {
  const [file] = await Promise.all([
    p.waitForEvent("download"),
    button(p, "Export " + format).click(),
  ]);
  expect(file.suggestedFilename()).toBe(
    "Coastal fieldwork." + (format === "JPEG" ? "jpg" : format.toLowerCase()),
  );
  return readFile(await file.path());
}
async function decode(p: Page, format: string) {
  const bytes = await download(p, format);
  return p.evaluate(
    async (data) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(data)]));
      const { width, height } = bitmap;
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      const rgba = ctx.getImageData(0, 0, width, height).data;
      let painted = 0,
        teal = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        if (rgba[i + 3] === 255) painted++;
        if (
          rgba[i]! < 55 &&
          rgba[i + 1]! > 100 &&
          rgba[i + 1]! < 170 &&
          rgba[i + 2]! > 85 &&
          rgba[i + 2]! < 145
        )
          teal++;
      }
      bitmap.close();
      return { width, height, alpha: rgba[3], painted, teal };
    },
    [...bytes],
  );
}
test("offline raster export includes distant cards and a crossing wire, or just selection or crop", async ({
  page: p,
  context,
  baseURL,
}) => {
  const surface = await setup(p);
  await note(p, 235, "Station A");
  await note(p, 675, "Station B");
  await button(p, "Connect card").dragTo(surface, {
    targetPosition: { x: 235, y: 210 },
  });
  await expect(p.locator("[data-wires]")).toHaveAttribute("data-wires", "1");
  await surface.click({ position: { x: 675, y: 210 } });
  await expect(surface).toHaveAttribute("data-selected", "1");
  // Move the live viewport away from both cards without modifying their geometry.
  await p.keyboard.down("Space");
  await surface.dragTo(surface, {
    sourcePosition: { x: 780, y: 290 },
    targetPosition: { x: 150, y: 290 },
  });
  await p.keyboard.up("Space");
  await p.route(
    (url) => url.origin === baseURL && /^\/assets\/[\w.-]+$/.test(url.pathname),
    (r) => r.fulfill({ path: "dist" + new URL(r.request().url()).pathname }),
  );
  await context.setOffline(true);
  await button(p, "Import and export").click();
  await p.getByLabel("Transparent").check();
  const png = await decode(p, "PNG");
  expect(png.alpha).toBe(0);
  expect(png.painted).toBeGreaterThan(10000);
  expect(png.teal).toBeGreaterThan(10);
  const area = p.getByRole("combobox", { name: "Area" });
  await area.selectOption("selection");
  const selected = await decode(p, "PNG");
  expect(selected.width).toBeLessThan(png.width);
  expect(selected.painted).toBeLessThan(png.painted);
  await area.selectOption("region");
  const left = p.getByRole("spinbutton", { name: "left" });
  const lx = Number(await left.inputValue()),
    ty = Number(await p.getByRole("spinbutton", { name: "top" }).inputValue());
  await p.getByRole("spinbutton", { name: "right" }).fill(String(lx + 152));
  await p.getByRole("spinbutton", { name: "bottom" }).fill(String(ty + 83));
  await button(p, "Preview rectangle").click();
  await p.getByRole("combobox", { name: "Format" }).selectOption("jpeg");
  const jpeg = await decode(p, "JPEG");
  expect([jpeg.width, jpeg.height, jpeg.alpha]).toEqual([200, 131, 255]);
});
test("presentation creates independent PDF pages, validates bounds and releases its encoder", async ({
  page: p,
}) => {
  await setup(p);
  await note(p, 225, "First light");
  await frame(p, "Morning survey");
  await note(p, 660, "Low tide");
  await frame(p, "Afternoon survey");
  await button(p, "Import and export").click();
  await p.getByRole("combobox", { name: "Area" }).selectOption("presentation");
  await p.getByLabel("Orientation").selectOption("portrait");
  await p.getByLabel("Page size").selectOption("Letter");
  await p.getByLabel("Resolution").selectOption("8");
  await expect(p.locator(".be-footer")).toContainText("40 MP");
  await expect(button(p, "Export PDF")).toBeDisabled();
  await p.getByLabel("Resolution").selectOption("1");
  await button(p, "Next export page").click();
  await expect(p.locator(".be-caption")).toContainText("2 / 2");
  const bytes = await download(p, "PDF");
  await expect.poll(() => p.workers().length).toBe(0);
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data: new Uint8Array(bytes),
  });
  try {
    const pdf = await task.promise;
    expect(pdf.numPages).toBe(2);
    for (const n of [1, 2]) {
      const page = await pdf.getPage(n);
      expect(page.view).toEqual([0, 0, 612, 792]);
      expect((await page.getOperatorList()).fnArray.length).toBeGreaterThan(10);
    }
  } finally {
    await task.destroy();
  }
});
