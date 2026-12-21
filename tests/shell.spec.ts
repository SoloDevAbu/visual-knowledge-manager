import { test, expect } from "@playwright/test";

test("uses only local assets and remains interactive offline", async ({
  page,
  context,
  baseURL,
}) => {
  const failures: string[] = [];
  page.on("pageerror", (e) => failures.push(e.message));
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (new URL(url).origin === baseURL) return route.continue();
    failures.push(url);
    return route.abort();
  });
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveText("Browser preview");
  await expect(page.locator(".brand img")).toHaveJSProperty(
    "naturalWidth",
    512,
  );
  await context.setOffline(true);
  await page.getByRole("button", { name: "Use dark theme" }).click();
  await page.getByText("Settings", { exact: true }).click();
  const theme = page.getByRole("checkbox", { name: "Dark theme" });
  await expect(theme).toBeChecked();
  await theme.uncheck();
  await page.getByRole("button", { name: "Back to overview" }).click();
  await expect(
    page.getByRole("heading", { name: "Your workspace" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Use dark theme" }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Browser preview");
  expect(failures).toEqual([]);
});

test("organizes boards offline with shortcuts, references and safe deletion", async ({
  page,
  context,
}) => {
  await page.goto("/");
  const main = page.getByRole("main"),
    nav = page.getByRole("navigation"),
    dialog = page.getByRole("dialog");
  const click = (name: string, area = main) =>
    area.getByRole("button", { name, exact: true }).click();
  async function create(title: string) {
    await dialog.getByRole("textbox").fill(title);
    await dialog.getByRole("textbox").press("Enter");
    await expect(main.locator("h1")).toHaveText(title);
  }
  await expect(page.getByRole("status")).toHaveText("Browser preview");
  await context.setOffline(true);
  await page.getByRole("textbox").fill("Studio");
  await click("Create workspace");
  await click("New project");
  await create("Summer");
  await page.keyboard.press("Control+Shift+n");
  await create("Drafts");
  await page.keyboard.press("Control+n");
  await create("Plan");
  await expect(
    page.getByRole("region", { name: "Board workspace" }),
  ).toBeVisible();
  await click("Add to favorites");
  await click("New collection", nav);
  await create("Pinned");
  await click("Favorites", nav);
  const board = main.getByRole("button", { name: "Plan", exact: true });
  await board.press("Shift+F10");
  await click("Add to collection", dialog);
  await click("Pinned", dialog);
  await click("Pinned", nav);
  await expect(board).toBeVisible();
  await click("Actions for Plan");
  await click("Remove from collection", dialog);
  await expect(board).toHaveCount(0);
  await click("Recent", nav);
  await board.press("F2");
  await page.getByLabel("Rename").fill("Revised");
  await page.getByLabel("Rename").press("Enter");
  await click("Actions for Revised");
  await click("Duplicate", dialog);
  await expect(main.locator("h1")).toHaveText("Revised copy");
  await click("Actions for Revised copy");
  await click("Delete board", dialog);
  await expect(dialog).toContainText("Knowledge items will be kept");
  await click("Delete board", dialog);
  await click("Actions for Summer");
  await click("Delete project", dialog);
  await click("Delete project", dialog);
  await expect(dialog.getByRole("alert")).toContainText("Move or remove");
  await page.keyboard.press("Escape");
  await click("Expand Summer", nav);
  await click("Expand Drafts", nav);
  await nav
    .getByRole("button", { name: "Revised", exact: true })
    .dragTo(nav.getByRole("button", { name: "Overview" }));
  await expect(
    main.getByRole("button", { name: "Revised", exact: true }),
  ).toBeVisible();
  await click("List view");
  await page.getByRole("searchbox").fill("absent");
  await expect(main).toContainText("No matching boards");
  await page.keyboard.press("Control+b");
  await expect(nav).toBeVisible();
  await page.getByRole("searchbox").clear();
  await page.getByRole("searchbox").blur();
  await page.keyboard.press("Control+b");
  await expect(nav).toHaveCount(0);
  await page.keyboard.press("Control+b");
  await nav.getByRole("button", { name: "Overview" }).press("ArrowDown");
  await expect(nav.getByRole("button", { name: "All boards" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(main.locator("h1")).toHaveText("All boards");
  await page.setViewportSize({ width: 640, height: 480 });
  await expect(
    main.getByRole("button", { name: "Revised", exact: true }),
  ).toBeVisible();
  expect(await main.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  await context.setOffline(false);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Your workspace" }),
  ).toBeVisible();
});

test("switches independent workspaces, sorts and moves boards with menus", async ({
  page,
}) => {
  await page.goto("/");
  const main = page.getByRole("main"),
    dialog = page.getByRole("dialog");
  const click = (name: string, area = main) =>
    area.getByRole("button", { name, exact: true }).click();
  const switcher = page.locator(".switch");
  async function submit(name: string) {
    await dialog.getByRole("textbox").fill(name);
    await dialog.getByRole("textbox").press("Enter");
    await expect(dialog).toHaveCount(0);
  }
  await page.getByRole("textbox").fill("Alpha");
  await click("Create workspace");
  for (const title of ["Zulu", "Atlas"]) {
    await click("New board");
    await submit(title);
    await expect(main.locator("h1")).toHaveText(title);
    await click("Alpha");
  }
  await page.getByLabel("Sort boards").selectOption("name");
  await expect(page.locator(".tile .label")).toHaveText(["Atlas", "Zulu"]);
  await switcher.click();
  await click("New workspace", dialog);
  await submit("Beta");
  await expect(switcher).toHaveText("Beta");
  await expect(main).toContainText("No boards yet");
  await click("Actions for Beta");
  await click("Delete workspace", dialog);
  await click("Delete workspace", dialog);
  await click("Open an existing workspace");
  await click("Alpha", dialog);
  await click("New folder");
  await submit("Ideas");
  await click("Alpha");
  await click("Actions for Atlas");
  await click("Move to…", dialog);
  await click("Ideas", dialog);
  await click("Move to Ideas", dialog);
  await expect(page.locator(".tile .label")).toHaveText(["Zulu"]);
  await click("Ideas");
  await expect(page.locator(".tile .label")).toHaveText(["Atlas"]);
  await page.getByRole("separator").press("ArrowRight");
  await expect(page.getByRole("separator")).toHaveAttribute(
    "aria-valuenow",
    "256",
  );
});
