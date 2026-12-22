import { test, expect, type Page } from "@playwright/test";
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
async function start(page: Page) {
  await page.goto("/");
  await page.getByRole("textbox").fill("Design");
  await button(page, "Create workspace").click();
  await button(page, "New board").click();
  const field = page.getByRole("dialog").getByRole("textbox");
  await field.fill("Planning");
  await field.press("Enter");
  await expect(button(page, "Note card")).toBeEnabled();
  return page.locator(".surface");
}
async function add(page: Page, x: number, y: number, title: string) {
  await page.locator(".surface").dblclick({ position: { x, y } });
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Card text").fill("Ideas for " + title);
  await button(page, "Add card").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}
test("offline card commands, grouping, history and native text shortcuts", async ({
  page,
  context,
}) => {
  const surface = await start(page);
  await context.setOffline(true);
  await add(page, 200, 230, "Research");
  await button(page, "Sky").click();
  await add(page, 520, 270, "Decisions");
  await expect(surface).toHaveAttribute("data-visible", "2");
  await surface.click({ position: { x: 185, y: 220 }, modifiers: ["Shift"] });
  await expect(surface).toHaveAttribute("data-selected", "2");
  await surface.press("Control+g");
  await expect(button(page, "Ungroup")).toBeVisible();
  await surface.press("Escape");
  await surface.click({ position: { x: 185, y: 220 } });
  await expect(surface).toHaveAttribute("data-selected", "2");
  await surface.press("Control+d");
  await expect(surface).toHaveAttribute("data-visible", "4");
  await surface.press("Control+x");
  await expect(surface).toHaveAttribute("data-visible", "2");
  await surface.press("Control+v");
  await expect(surface).toHaveAttribute("data-visible", "4");
  await surface.press("Delete");
  await expect(surface).toHaveAttribute("data-visible", "2");
  await surface.press("Control+z");
  await expect(surface).toHaveAttribute("data-visible", "4");
  await surface.press("Control+Shift+z");
  await expect(surface).toHaveAttribute("data-visible", "2");
  await surface.press("Control+a");
  await expect(surface).toHaveAttribute("data-selected", "2");
  await surface.press("Control+Shift+g");
  await expect(button(page, "Group")).toBeVisible();
  await surface.dblclick({ position: { x: 185, y: 220 } });
  const text = page.getByLabel("Card text");
  await text.press("Control+a");
  await text.press("Backspace");
  await expect(text).toHaveValue("");
  await text.fill("Revised");
  await button(page, "Save").click();
  await surface.press("Control+z");
  await button(page, "Edit card").click();
  await expect(text).toHaveValue("Ideas for Research");
  await text.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await surface.press("Control+y");
  await button(page, "Edit card").click();
  await expect(text).toHaveValue("Revised");
});
test("marquee, move, resize, cancel, layering and independent board histories", async ({
  page,
}) => {
  const surface = await start(page);
  await add(page, 200, 240, "One");
  await add(page, 510, 240, "Two");
  const box = (await surface.boundingBox())!;
  const drag = async (
    x: number,
    y: number,
    a: number,
    b: number,
    cancel = false,
  ) => {
    await page.mouse.move(box.x + x, box.y + y);
    await page.mouse.down();
    await page.mouse.move(box.x + a, box.y + b, { steps: 6 });
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
  };
  await drag(40, 120, 670, 332);
  await expect(surface).toHaveAttribute("data-selected", "2");
  await drag(200, 240, 240, 290, true);
  await expect(surface).toHaveAttribute("data-edits", "2");
  await surface.press("Escape");
  await drag(200, 240, 510, 240);
  await expect(surface).toHaveAttribute("data-edits", "3");
  await surface.press("Escape");
  await surface.click({ position: { x: 510, y: 240 }, button: "right" });
  await button(page, "Send to back").click();
  await surface.dblclick({ position: { x: 510, y: 240 } });
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue("One");
  await button(page, "Cancel").click();
  await drag(630, 318, 700, 368);
  await expect(surface).toHaveAttribute("data-edits", "5");
  await surface.press("Escape");
  await surface.click({ position: { x: 680, y: 340 } });
  await expect(surface).toHaveAttribute("data-selected", "1");
  await button(page, "New board").click();
  const input = page.getByRole("dialog").getByRole("textbox");
  await input.fill("Separate");
  await input.press("Enter");
  await expect(button(page, "Undo")).toBeDisabled();
  await button(page, "Overview").click();
  await button(page, "Planning").click();
  await expect(surface).toHaveAttribute("data-visible", "2");
  await button(page, "Undo").click();
  await surface.press("Escape");
  await surface.click({ position: { x: 680, y: 340 } });
  await expect(surface).toHaveAttribute("data-selected", "0");
});

test("text card gestures honor zoom, selection survives culling and Escape cancels a resize", async ({
  page,
}) => {
  const surface = await start(page);
  await button(page, "Text card").click();
  await page.getByLabel("Card text").fill("Short text");
  await button(page, "Add card").click();
  await expect(surface).toHaveAttribute("data-visible", "1");
  await surface.press("+");
  const r = (await surface.boundingBox())!;
  const x = r.x + r.width / 2,
    y = r.y + r.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 125, y, { steps: 5 });
  await page.mouse.up();
  await expect(surface).toHaveAttribute("data-edits", "2");
  await page.mouse.move(x + 275, y + 60);
  await page.mouse.down();
  await page.mouse.move(x + 310, y + 90);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(surface).toHaveAttribute("data-edits", "2");
  await surface.press("0");
  await surface.press("Escape");
  await page.mouse.click(x + 215, y);
  await expect(surface).toHaveAttribute("data-selected", "1");
  await surface.dispatchEvent("wheel", { deltaX: 2000, deltaY: 0 });
  await expect(surface).toHaveAttribute("data-visible", "0");
  await expect(surface).toHaveAttribute("data-selected", "1");
  await surface.press("ArrowLeft");
  await expect(surface).toHaveAttribute("data-edits", "3");
  await surface.press("0");
  await expect(surface).toHaveAttribute("data-visible", "1");
  await surface.press("Enter");
  await expect(page.getByLabel("Card text")).toHaveValue("Short text");
});

test("a rejected native mutation leaves the original selection and no undo command", async ({
  page,
}) => {
  const { canvasFixture } = await import("./canvasFixture");
  await page.addInitScript(canvasFixture, {
    count: 100,
    pitch: 150,
    editing: true,
  });
  await page.addInitScript(() => {
    window.addEventListener("DOMContentLoaded", () => {
      const bridge = (
        globalThis as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (
              cmd: string,
              args: { request: string },
            ) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      const invoke = bridge.invoke;
      bridge.invoke = async (cmd, args) => {
        if (cmd === "storage" && JSON.parse(args.request).op === "edit")
          throw "conflict";
        return invoke(cmd, args);
      };
    });
  });
  await page.goto("/");
  const area = page.locator(".surface");
  await expect(area).toHaveAttribute("data-visible", /^[1-9]/);
  const r = (await area.boundingBox())!;
  await page.mouse.click(r.x + r.width / 2 + 30, r.y + r.height / 2 + 30);
  await expect(area).toHaveAttribute("data-selected", "1");
  await area.press("ArrowDown");
  await expect(page.getByRole("alert")).toContainText(
    "Changes were made elsewhere",
  );
  await expect(button(page, "Undo")).toBeDisabled();
  await expect(area).toHaveAttribute("data-selected", "1");
  await button(page, "Reload view").click();
  await expect(area).toHaveAttribute("data-selected", "0");
  await expect(button(page, "Undo")).toBeDisabled();
});
