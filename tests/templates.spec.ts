import { expect, test } from "@playwright/test";
import { canvasFixture } from "./canvasFixture";

// Browser contract test. The Rust suite checks actual snapshot application.
test("template gallery filters and appends through the board command", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1320, height: 900 });
  await page.addInitScript(canvasFixture, { count: 0, pitch: 90 });
  await page.addInitScript(() => {
    const port = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (cmd: string, args: { request: string }) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = port.invoke;
    port.invoke = async (cmd, args) => {
      if (cmd === "index_next") return { failed: false };
      if (cmd === "inbox") return 0;
      if (cmd === "productivity")
        return { tabs: [], recent: [], pinned: [], keys: {} };
      if (cmd === "templates") {
        if (JSON.parse(args.request).op === "list")
          return {
            rows: [
              {
                id: "custom",
                name: "Experiment",
                cards: [
                  [0, 0, 400, 300, 1, "frame"],
                  [20, 35, 135, 100, 3, "ellipse"],
                  [210, 55, 125, 160, 2, "diamond"],
                ],
              },
            ],
            more: false,
          };
        document.body.dataset.applied = args.request;
        return { board: "two" };
      }
      return invoke(cmd, args);
    };
  });
  await page.goto("/");
  await page.locator(".surface[data-frame]").waitFor();
  await page.getByRole("button", { name: "Command palette" }).waitFor();
  await page.keyboard.press("Control+Shift+p");
  const q = page.getByRole("combobox", { name: "Find a command or board" });
  await q.fill("templates");
  await q.press("Enter");
  const cards = page.locator(".tpl-grid button");
  await expect(cards).toHaveCount(10);
  if (process.env.PRODUCTIVITY_CAPTURE)
    await page.screenshot({ path: "docs/screenshots/templates.png" });
  await page.getByRole("button", { name: "Saved", exact: true }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards.locator("ellipse")).toHaveCount(1);
  await expect(cards.locator("polygon")).toHaveCount(1);
  await page.getByRole("button", { name: "Work", exact: true }).click();
  await expect(cards).toHaveCount(4);
  await page.getByLabel("Filter templates").fill("swot");
  await expect(cards).toHaveCount(1);
  await cards.first().click();
  await page.getByRole("button", { name: "Add to current board" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(
    JSON.parse((await page.locator("body").getAttribute("data-applied"))!),
  ).toMatchObject({ op: "apply", builtin: 8, board: "two" });
  await expect(page.locator("h1")).toHaveText("Spatial study");
});
