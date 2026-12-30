import { test, expect, type Page } from "@playwright/test";
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
async function board(p: Page) {
  await p.goto("/");
  await p.getByRole("textbox").fill("Atelier");
  await button(p, "Create workspace").click();
  await button(p, "New board").click();
  const field = p.getByRole("dialog").getByRole("textbox");
  await field.fill("Sketches");
  await field.press("Enter");
  await button(p, "Pen").waitFor();
  const surface = p.locator(".surface"),
    box = (await surface.boundingBox())!;
  async function drag(x: number, y: number, u: number, v: number) {
    await p.mouse.move(x + box.x, y + box.y);
    await p.mouse.down();
    await p.mouse.move(u + box.x, v + box.y, { steps: 10 });
    await p.mouse.up();
  }
  return { surface, drag };
}
test("draw offline, erase just the stroke, undo and restore an independent duplicate", async ({
  page: p,
}) => {
  const { surface, drag } = await board(p);
  await button(p, "Pen").click();
  await p.context().setOffline(true);
  await drag(170, 165, 470, 265);
  await expect(surface).toHaveAttribute("data-visible", "1");
  await expect(p.locator(".draw-preview")).toHaveCount(0);
  await button(p, "Stroke eraser").click();
  await drag(320, 200, 320, 230);
  await expect(surface).toHaveAttribute("data-visible", "0");
  await surface.press("Control+z");
  await expect(surface).toHaveAttribute("data-visible", "1");
  await surface.press("v");
  await surface.click({ position: { x: 320, y: 215 } });
  await expect(button(p, "Drawing style")).toBeVisible();
  await surface.press("Control+d");
  await expect(surface).toHaveAttribute("data-visible", "2");
  await surface.press("Control+z");
  await expect(surface).toHaveAttribute("data-visible", "1");
  await surface.press("Control+Shift+z");
  await expect(surface).toHaveAttribute("data-visible", "2");
});
test("create, style, rotate, and edit a shape then switch to a sticky note", async ({
  page: p,
}) => {
  const { surface, drag } = await board(p);
  await button(p, "Shapes").click();
  await button(p, "Diamond").click();
  await drag(180, 130, 400, 270);
  await expect(surface).toHaveAttribute("data-visible", "1");
  await button(p, "Drawing style").click();
  await p.getByLabel("Rotation (°)").fill("45");
  await p.getByLabel("Line style").selectOption("1");
  await p.getByLabel("Opacity (%)").fill("70");
  await button(p, "Apply style").click();
  await expect(surface).toHaveAttribute("data-edits", "2");
  await surface.dblclick({ position: { x: 290, y: 200 } });
  await p.getByLabel("Card text").fill("Decision");
  await button(p, "Save").click();
  await expect(surface).toHaveAttribute("data-edits", "3");
  await button(p, "Sticky note").click();
  await surface.click({ position: { x: 630, y: 260 } });
  await expect(surface).toHaveAttribute("data-visible", "2");
  await surface.press("Control+z");
  await expect(surface).toHaveAttribute("data-visible", "1");
  await button(p, "Pencil").click();
  await surface.press("Escape");
  await expect(surface).toHaveAttribute("data-tool", "select");
});
