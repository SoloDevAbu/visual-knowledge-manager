import { expect, test, type Page } from "@playwright/test";
import { canvasFixture } from "./canvasFixture";
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
async function command(page: Page, text: string) {
  await button(page, "Command palette").waitFor();
  await page.keyboard.press("Control+Shift+p");
  const query = page.getByRole("combobox", { name: "Find a command or board" });
  await query.fill(text);
  await query.press("Enter");
}
test("palette execution, pinned actions, independent cameras and tab lifecycle", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("textbox").fill("Atlas studio");
  await button(page, "Create workspace").click();
  await button(page, "New board").waitFor();
  for (const title of ["Research", "Expedition"]) {
    await command(page, "nwbrd");
    const field = page.getByRole("dialog").getByRole("textbox");
    await field.fill(title);
    await field.press("Enter");
    await expect(page.locator("h1")).toHaveText(title);
    await expect(page.locator(".surface[data-frame]")).toHaveCount(1);
    if (title === "Research") await button(page, "Zoom in").click();
  }
  await expect(page.locator(".percentage")).toHaveText("100%");
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.locator("h1")).toHaveText("Research");
  await expect(page.locator(".percentage")).toHaveText("125%");
  await page.keyboard.press("Alt+ArrowRight");
  await expect(page.locator("h1")).toHaveText("Expedition");
  await button(page, "Switch to Expedition").press("Shift+ArrowLeft");
  await expect(page.locator(".pd-tabs span")).toHaveText([
    "Expedition",
    "Research",
  ]);
  await page.keyboard.press("Control+PageDown");
  await expect(page.locator("h1")).toHaveText("Research");
  await expect(page.locator(".surface[data-frame]")).toHaveCount(1);
  await button(page, "Command palette").click();
  await button(page, "Pin New note").click();
  if (process.env.PRODUCTIVITY_CAPTURE)
    await page.screenshot({ path: "docs/screenshots/commands.png" });
  await page.keyboard.press("Escape");
  await button(page, "Run New note").click();
  const text = page.getByLabel("Card text");
  await text.fill("Stay here");
  await page.keyboard.press("Control+Shift+p");
  await expect(page.locator(".pd-modal")).toHaveCount(0);
  await expect(text).toHaveText("Stay here");
  await button(page, "Add card").click();
  await button(page, "Pen").waitFor();
  await command(page, "Draw with pen");
  await expect(page.locator(".surface")).toHaveAttribute("data-tool", "pen");
  await command(page, "Frames and layouts");
  await button(page, "Close organization").click();
  await command(page, "distraction");
  await expect(button(page, "Pen")).toBeHidden();
  await expect(page.locator("aside")).toBeHidden();
  await button(page, "Exit focus").click();
  await expect(page.locator("aside")).toBeVisible();
  await expect(button(page, "Pen")).toBeVisible();
  await button(page, "Close Research").click();
  await expect(page.locator("h1")).toHaveText("Expedition");
  await expect(page.locator(".pd-tabs")).toHaveCount(0);
});
test("shortcut conflicts, customization and reset", async ({ page }) => {
  await page.goto("/");
  await button(page, "Command palette").waitFor();
  await command(page, "keyboard shortcuts");
  const record = button(page, "Record Toggle sidebar");
  await record.click();
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("alert")).toContainText("Universal search");
  await page.keyboard.press("Control+Shift+j");
  await expect(record).toContainText("Shift+J");
  await button(page, "Close shortcuts").click();
  await page.keyboard.press("Control+Shift+j");
  await expect(page.locator("aside")).toHaveCount(0);
  await command(page, "keyboard shortcuts");
  await button(page, "Reset Toggle sidebar").click();
  await expect(record).toContainText("Ctrl+B");
  await button(page, "Restore app defaults").click();
  await button(page, "Close shortcuts").click();
  await page.keyboard.press("Control+b");
  await expect(page.locator("aside")).toBeVisible();
});
test("restored tabs and palette respect a failed autosave", async ({
  page,
}) => {
  await page.addInitScript(canvasFixture, { count: 0, pitch: 90 });
  await page.addInitScript(() => {
    const port = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (cmd: string, args: object) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = port.invoke;
    port.invoke = async (cmd, args) => {
      // A new card reads the top of this empty board before its rejected edit.
      if (
        cmd === "storage" &&
        JSON.parse((args as { request: string }).request).op === "stack"
      )
        return [];
      return cmd === "productivity"
        ? {
            tabs: [{ id: "other", workspace: "three", title: "Another board" }],
            pinned: [],
            recent: [],
            keys: {},
          }
        : invoke(cmd, args);
    };
  });
  await page.goto("/");
  await button(page, "Switch to Another board").waitFor();
  await button(page, "Note card").click();
  const text = page.getByLabel("Card text");
  await text.fill("Preserve this draft");
  await button(page, "Switch to Another board").click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { chunks: number }).chunks),
    )
    .toBeGreaterThan(0);
  await expect(page.locator(".note-footer")).toContainText("Save failed");
  await expect(text).toHaveText("Preserve this draft");
  await expect(page.locator("h1")).toHaveText("Spatial study");
  await button(page, "Import and export").click();
  await expect(page.locator(".note-footer")).toContainText("Save failed");
  await expect(
    page.getByRole("dialog", { name: "Import and export" }),
  ).toHaveCount(0);
  await expect(text).toHaveText("Preserve this draft");
});

test("export command targets the active tab and holds it until dismissal", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("textbox").fill("Local studio");
  await button(page, "Create workspace").click();
  await button(page, "New board").waitFor();
  for (const title of ["One", "Two"]) {
    await command(page, "New board");
    const name = page.getByRole("dialog").getByRole("textbox");
    await name.fill(title);
    await name.press("Enter");
    await expect(page.locator("h1")).toHaveText(title);
    await button(page, "Frames and layouts").waitFor();
  }
  await command(page, "Export board");
  const dialog = page.getByRole("dialog", { name: "Import and export" });
  await expect(
    dialog.getByRole("button", { name: "Board", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+PageDown");
  await expect(page.locator("h1")).toHaveText("Two");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("Control+PageDown");
  await expect(page.locator("h1")).toHaveText("One");
});
