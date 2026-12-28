import { test, expect, type Page } from "@playwright/test";
import { filesFixture } from "./filesFixture";
import type { Edit } from "../src/canvas/geometry";

declare global {
  interface Window {
    fileTest: { edits: Edit[][]; events: string[]; cancelled: boolean };
  }
}
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
async function start(p: Page, count = 2) {
  await p.addInitScript(filesFixture, count);
  await p.goto("/");
  await button(p, "Import files").waitFor();
}
test("simulated picker, unique copies, clipboard, delete and undo share file identity", async ({
  page: p,
}) => {
  await start(p);
  await button(p, "Import files").click();
  const s = p.locator(".surface");
  const edits = (i: number) => p.evaluate((i) => window.fileTest.edits[i], i);
  await expect(s).toHaveAttribute("data-selected", "2");
  const batch = (await edits(0))!;
  expect(batch[0]!.x).not.toBe(batch[1]!.x);
  expect(batch[0]!.card!.file!.media).toBe("application/pdf");
  await s.press("Control+g");
  await expect(s).toHaveAttribute("data-edits", "2");
  await s.press("Control+c");
  await s.press("Control+v");
  await expect(s).toHaveAttribute("data-edits", "3");
  const copy = (await edits(2))!;
  expect(copy[0]!.item).not.toBe(batch[0]!.item);
  expect(copy[0]!.card!.file).toEqual(batch[0]!.card!.file);
  expect(copy[0]!.cluster).toBe(copy[1]!.cluster);
  await s.press("Delete");
  await expect(s).toHaveAttribute("data-edits", "4");
  await s.press("Control+z");
  await expect(s).toHaveAttribute("data-edits", "5");
  expect((await edits(4))![0]!.restore).toBeGreaterThan(0);
  await s.press("Control+Shift+z");
  await expect(s).toHaveAttribute("data-edits", "6");
});
test("simulated physical drop maps to board coordinates and supports independent display names", async ({
  page: p,
}) => {
  await start(p, 1);
  const s = p.locator(".surface");
  await s.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    window.dispatchEvent(
      new CustomEvent("vkm-drop", {
        detail: {
          x: (rect.left + el.clientWidth / 2 + 20) * devicePixelRatio,
          y: (rect.top + el.clientHeight / 2 - 30) * devicePixelRatio,
          batch: { ticket: "drop", count: 1 },
        },
      }),
    );
  });
  await expect(s).toHaveAttribute("data-edits", "1");
  const item = await p.evaluate(() => window.fileTest.edits[0]![0]!);
  expect(item.x + item.width / 2).toBeCloseTo(20);
  expect(item.y + item.height / 2).toBeCloseTo(-30);
  await button(p, "Edit card").click();
  const name = p.getByLabel("Display name");
  await expect(name).toHaveValue("Survey notes.pdf");
  await name.fill("Rename only this placement");
  await button(p, "Rename card").click();
  await expect(s).toHaveAttribute("data-edits", "2");
  expect(
    await p.evaluate(() => window.fileTest.edits[1]![0]!.card!.file!.id),
  ).toBe(item.card!.file!.id);
});
test("library filters, previews, recovery, conversion, adding to the board and cleanup", async ({
  page: p,
}) => {
  await start(p);
  await button(p, "Assets").click();
  await expect(p.locator(".asset-art canvas")).toHaveCount(1);
  await button(p, "Asset list").click();
  await p.getByLabel("Filter filenames").fill("Walk");
  await expect(p.locator(".asset-list button")).toHaveCount(1);
  await p.getByText("Walking route.mp4").click();
  await expect(p.getByText(/Linked · missing/)).toBeVisible();
  await button(p, "Relink").click();
  await expect(p.getByText(/Linked · available/)).toBeVisible();
  await button(p, "Make managed copy").click();
  await expect(p.getByText(/Managed · available/)).toBeVisible();
  await button(p, "Add to board").click();
  await expect(p.locator(".surface")).toHaveAttribute("data-edits", "1");
  await expect(p.locator(".asset-art")).toHaveCount(0);
});
test("a simulated cancelled transfer makes no partial placement gesture", async ({
  page: p,
}) => {
  await start(p, 100);
  await button(p, "Import files").click();
  await button(p, "Cancel import").click();
  await expect(p.getByText(/Cancelled ·/)).toBeVisible();
  expect(await p.evaluate(() => window.fileTest.edits)).toEqual([]);
});
