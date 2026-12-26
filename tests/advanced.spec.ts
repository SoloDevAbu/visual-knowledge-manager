import { test, expect, type Page } from "@playwright/test";
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
async function start(p: Page) {
  await p.goto("/");
  await p.getByRole("textbox").fill("Studio");
  await button(p, "Create workspace").click();
  await button(p, "New board").click();
  const title = p.getByRole("dialog").getByRole("textbox");
  await title.fill("Field journal");
  await title.press("Enter");
  await button(p, "Note card").click();
  const body = p.getByLabel("Card text");
  await expect(body).toBeVisible();
  return body;
}
test("Markdown editing, offline highlighting, source protection and undo", async ({
  page: p,
  context,
}) => {
  const body = await start(p);
  const modules = () =>
    p.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .map((r) => r.name)
        .join("\n"),
    );
  expect(await modules()).not.toMatch(
    /assets\/(markdown|syntax|tables|javascript)-/,
  );
  await p.route(
    /^http:\/\/127\.0\.0\.1:4173\/assets\/(markdown|syntax|rust|python)-[\w-]+\.js$/,
    (r) => r.fulfill({ path: "dist" + new URL(r.request().url()).pathname }),
  );
  await context.setOffline(true);
  await button(p, "Markdown source").click();
  const source = p.getByRole("textbox", { name: "Markdown source" });
  await source.fill(
    "## 海 🌊\n\n- [x] Check\n- [ ] Next\n\n```rust\nfn main() {}\n```",
  );
  await button(p, "Formatted view").click();
  await expect(body.locator("h2")).toHaveText("海 🌊");
  await expect(body.getByRole("checkbox").first()).toBeChecked();
  await expect(body.locator("pre .hljs-keyword")).toHaveText("fn");
  expect(await modules()).not.toMatch(/assets\/(tables|javascript)-/);
  await body.locator("pre").click();
  await p.getByLabel("Code language").selectOption("python");
  await button(p, "Line numbers").click();
  await button(p, "Wrap").click();
  await expect(body.locator(".line-number")).toHaveCount(1);
  await body.press("End");
  await body.press("Tab");
  await expect(body.locator("pre")).toHaveText(/ {2}$/);
  await body.locator("h2").click();
  await button(p, "Markdown source").click();
  await expect(button(p, "Edit anyway")).toBeVisible();
  await button(p, "Cancel").click();
  await body.press("Control+Enter");
  const surface = p.locator(".surface");
  await expect(body).toHaveCount(0);
  await surface.press("Control+z");
  await expect(surface).toHaveAttribute("data-visible", "0");
  await surface.press("Control+y");
  await surface.press("Enter");
  await expect(
    body.locator('pre[data-language="python"][data-wrap="true"]'),
  ).toBeVisible();
});
test("interactive nested tasks, typed formatting, slash commands and block movement", async ({
  page: p,
}) => {
  const body = await start(p);
  await body.pressSequentially("# Field");
  await expect(body.locator("h1")).toHaveText("Field");
  await body.press("Enter");
  await p.keyboard.type("/task");
  await p.keyboard.press("Enter");
  await p.keyboard.type("**First**");
  await expect(body.locator("strong")).toHaveText("First");
  await body.press("Enter");
  await p.keyboard.type("Second");
  await body.press("Tab");
  await expect(body.locator("li li")).toHaveCount(1);
  await body.getByRole("checkbox").last().click();
  await expect(body.getByRole("checkbox").last()).toBeChecked();
  await body.press("Control+Enter");
  await p.locator(".surface").press("Enter");
  await expect(body.getByRole("checkbox").last()).toBeChecked();
  await body.locator("h1").click();
  await body.press("Alt+ArrowDown");
  await expect(body.locator("h1:last-child")).toHaveText("Field");
  await button(p, "Block actions").click();
  await button(p, "Duplicate block").click();
  await expect(body.locator("h1")).toHaveCount(2);
});
test("table editing, keyboard navigation, paste and undo", async ({
  page: p,
}) => {
  const body = await start(p);
  await button(p, "Insert block").click();
  await button(p, "Table").click();
  await p.getByLabel("Rows", { exact: true }).fill("2");
  await button(p, "Create table").click();
  await expect(body.locator("tr")).toHaveCount(2);
  await body.locator("th").first().click();
  await p.keyboard.type("One");
  await p.keyboard.press("Tab");
  await p.keyboard.type("Two");
  await expect(body.locator("th").nth(1)).toHaveText("Two");
  const action = async (name: string) => {
    await button(p, "Table actions").click();
    await button(p, name).click();
  };
  await action("Row below");
  await expect(body.locator("tr")).toHaveCount(3);
  await action("Column right");
  await expect(body.locator("th")).toHaveCount(4);
  await action("Header column");
  await expect(body.locator("th")).toHaveCount(6);
  await body.locator("td").first().click();
  await body.evaluate((el) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "x\ty\nz\tw");
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(body.locator("td").getByText("w", { exact: true })).toHaveCount(
    1,
  );
  await action("Merge cells");
  await expect(body.locator('td[colspan="2"]')).toHaveCount(1);
  await action("Split cell");
  await expect(body.locator("td")).toHaveCount(6);
  await body.press("Control+z");
  await expect(body.locator('td[colspan="2"]')).toHaveCount(1);
});
test("references resolve by item after a rename and wait for source saves", async ({
  page: p,
}) => {
  const body = await start(p),
    title = p.getByLabel("Title", { exact: true }),
    surface = p.locator(".surface");
  await title.fill("Coast");
  await body.fill("Shared plan");
  await body.press("Control+Enter");
  await surface.dblclick({ position: { x: 100, y: 140 } });
  await title.fill("Journal");
  await body.pressSequentially("[[Coast]]");
  await expect(body.locator("[data-note]")).toHaveText("Coast");
  await body.locator("[data-note]").click();
  await expect(body).toHaveText("Shared plan");
  await title.fill("Shore");
  await body.press("Control+Enter");
  await surface.dblclick({ position: { x: 100, y: 140 } });
  await body.locator("[data-note]").click();
  await expect(title).toHaveValue("Shore");
});

test("source autosaves before leaving, copy as Markdown and clipboard paste", async ({
  page: p,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const body = await start(p);
  await button(p, "Markdown source").click();
  const area = p.getByRole("textbox", { name: "Markdown source" });
  await area.fill("# 海\n\n**Details**");
  await expect(p.locator(".note-footer")).toContainText("Saved");
  await area.press("Control+Enter");
  await expect(body).toHaveCount(0);
  await p.locator(".surface").press("Enter");
  await expect(body.locator("h1")).toHaveText("海");
  await button(p, "Block actions").click();
  await button(p, "Copy as Markdown").click();
  await expect
    .poll(() => p.evaluate(() => navigator.clipboard.readText()))
    .toContain("**Details**");
  await body.press("Control+a");
  await body.evaluate((el) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/plain",
      "## Paste\n\n```go\nfunc run() {}\n```",
    );
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(body.locator("h2")).toHaveText("Paste");
  await body.locator("pre").click();
  await button(p, "Copy code").click();
  await expect
    .poll(() => p.evaluate(() => navigator.clipboard.readText()))
    .toBe("func run() {}");
});
test("cross-board references open one editor after a pending save", async ({
  page: p,
}) => {
  const body = await start(p);
  await p.getByLabel("Title", { exact: true }).fill("Destination");
  await body.fill("Board one");
  await button(p, "New board").click();
  const name = p.getByRole("dialog").getByRole("textbox");
  await name.fill("Second");
  await name.press("Enter");
  await button(p, "Note card").click();
  await body.pressSequentially("[[Des");
  await button(p, "Destination").click();
  await body.locator("[data-note]").click();
  await expect(body).toHaveCount(1);
  await expect(body).toHaveText("Board one");
  await expect(p.getByRole("heading", { name: "Field journal" })).toBeVisible();
});
