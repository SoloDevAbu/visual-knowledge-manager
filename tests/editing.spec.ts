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
  // Resolve only the locally bundled editor assets while Chrome is offline,
  // as the desktop asset protocol does without a network connection.
  await page.route(
    /^http:\/\/127\.0\.0\.1:4173\/assets\/(?:RichNote|drafts|model|link-horizontal|text-align-start)-[\w-]+\.(css|js)$/,
    (r) => r.fulfill({ path: "dist" + new URL(r.request().url()).pathname }),
  );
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
  await expect(text).toHaveText("");
  await text.fill("Revised");
  await button(page, "Save").click();
  await surface.press("Control+z");
  await button(page, "Edit card").click();
  await expect(text).toHaveText("Ideas for Research");
  await text.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await surface.press("Control+y");
  await button(page, "Edit card").click();
  await expect(text).toHaveText("Revised");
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
  await button(page, "Close note").click();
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
  await area.press("Enter");
  const draft = page.getByLabel("Card text");
  await draft.fill("Preserve my draft");
  await button(page, "Overview").click();
  await expect(page.locator(".note-footer")).toContainText("Save failed");
  await button(page, "Retry").click();
  await expect(button(page, "Save as copy")).toBeVisible();
  await expect(draft).toHaveText("Preserve my draft");
  await draft.press("Escape");
  await button(page, "Discard").click();
  await expect(draft).toHaveCount(0);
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

test("rich formatting, sanitized paste, canvas history, duplication and board navigation", async ({
  page,
}) => {
  const area = await start(page);
  expect(
    await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .some((e) => e.name.includes("RichNote-")),
    ),
  ).toBe(false);
  await button(page, "Note card").click();
  const title = page.getByLabel("Title", { exact: true }),
    body = page.getByLabel("Card text");
  await title.fill("観察");
  await title.press("Tab");
  await expect(body).toBeFocused();
  await page.keyboard.insertText("海 🌊");
  await body.press("Control+a");
  for (const key of ["b", "i", "u"]) await body.press("Control+" + key);
  await expect(body.locator("strong em u")).toHaveText("海 🌊");
  await body.press("Control+z");
  await expect(body.locator("u")).toHaveCount(0);
  await body.press("Control+Shift+z");
  await expect(button(page, "Underline")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByLabel("Text style").selectOption("h2");
  await page.getByLabel("Alignment").selectOption("right");
  await page.getByLabel("Text color").selectOption("blue");
  await expect(
    body.locator("h2[data-align=right] [data-tone=blue]"),
  ).toHaveText("海 🌊");
  await body.press("Control+k");
  const url = page.getByLabel("Link URL");
  await url.fill("javascript:x");
  await url.press("Enter");
  await expect(page.getByRole("alert")).toContainText("HTTP");
  await url.fill("https://example.test");
  await url.press("Enter");
  await expect(body.locator("a")).toHaveAttribute(
    "href",
    "https://example.test/",
  );
  await expect(page.locator(".note-footer")).toContainText("Saved");
  await body.press("Control+Enter");
  await expect(body).toHaveCount(0);
  await area.press("Control+d");
  await expect(area).toHaveAttribute("data-visible", "2");
  await area.press("Enter");
  await expect(body.locator("h2 a")).toHaveText("海 🌊");
  await body.press("Control+a");
  await body.evaluate((el) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/html",
      '<p><mark>local</mark><img src="https://example.test/x" onerror="alert(1)"><a href="javascript:x"> text</a><script>bad()</script></p>',
    );
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(body.locator("mark")).toHaveText("local");
  await expect(body.locator("img,a,script")).toHaveCount(0);
  await button(page, "Overview").click();
  await expect(body).toHaveCount(0);
  await button(page, "Planning").click();
  await expect(area).toHaveAttribute("data-visible", "2");
  await area.press("Control+z");
  await expect(area).toHaveAttribute("data-selected", "1");
  await area.press("Enter");
  await expect(body.locator("a")).toHaveText("海 🌊");
  await body.press("Escape");
  await area.press("Control+y");
  await area.press("Enter");
  await expect(body.locator("mark")).toHaveText("local");
});

test("one editor stays anchored and unsaved changes require confirmation", async ({
  page,
}) => {
  const area = await start(page);
  await area.dblclick({ position: { x: 120, y: 140 } });
  const body = page.getByLabel("Card text");
  await expect(body).toHaveCount(1);
  await page.setViewportSize({ width: 880, height: 600 });
  const rect = (await page.getByRole("dialog").boundingBox())!;
  expect(rect.x + rect.width).toBeLessThan(880);
  await body.fill("Keep draft");
  await body.press("Escape");
  await expect(button(page, "Keep editing")).toBeVisible();
  await button(page, "Keep editing").click();
  await expect(body).toHaveText("Keep draft");
  await body.press("Escape");
  await button(page, "Discard").click();
  await expect(body).toHaveCount(0);
  await expect(button(page, "Undo")).toBeDisabled();
});

test("list and quote controls, link editing and editor cleanup across autosaves", async ({
  page,
}) => {
  const area = await start(page);
  await button(page, "Note card").click();
  const body = page.getByLabel("Card text");
  await body.fill("First");
  await button(page, "Bulleted list").click();
  await expect(body.locator("ul li")).toHaveText("First");
  await body.press("End");
  await body.press("Enter");
  await page.keyboard.insertText("Second");
  await button(page, "Numbered list").click();
  await expect(body.locator("ol li")).toHaveCount(2);
  await button(page, "Numbered list").click();
  await button(page, "Blockquote").click();
  await expect(body.locator("blockquote")).toHaveText("Second");
  await body.press("Home");
  await body.press("Shift+End");
  for (const name of ["Highlight", "Inline code", "Strikethrough"])
    await button(page, name).click();
  await expect(body.locator("s code mark")).toHaveText("Second");
  await button(page, "Clear formatting").click();
  await expect(body.locator("mark,code,s")).toHaveCount(0);
  await button(page, "Link").click();
  const url = page.getByLabel("Link URL");
  await url.fill("https://example.test/1");
  await button(page, "Apply link").click();
  await body.locator("a").click();
  await expect(url).toHaveValue("https://example.test/1");
  await url.fill("https://example.test/2");
  await url.press("Enter");
  await expect(body.locator("a")).toHaveAttribute(
    "href",
    "https://example.test/2",
  );
  await expect(page.locator(".note-footer")).toContainText("Saved");
  await page.getByLabel("Title", { exact: true }).fill("Session");
  await expect(page.locator(".note-footer")).toContainText("Saved");
  await body.press("Control+Enter");
  await expect(body).toHaveCount(0);
  await area.press("Control+z");
  await expect(area).toHaveAttribute("data-visible", "0");
  await area.press("Control+y");
  await area.press("Enter");
  await expect(body.locator("ol li")).toHaveText("First");
  await expect(body.locator("blockquote a")).toHaveAttribute(
    "href",
    "https://example.test/2",
  );
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Session",
  );
});

test("native close protocol waits for an acknowledged write", async ({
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
      type Bridge = {
        invoke: (
          cmd: string,
          args: { request: string; active: boolean; quit: boolean },
        ) => Promise<unknown>;
      };
      const w = window as unknown as {
        __TAURI_INTERNALS__: Bridge;
        release: () => void;
        quit?: boolean;
      };
      const bridge = w.__TAURI_INTERNALS__,
        invoke = bridge.invoke;
      bridge.invoke = async (cmd, args) => {
        if (cmd === "editing" && !args.active) w.quit = args.quit;
        if (cmd === "storage" && JSON.parse(args.request).op === "edit")
          await new Promise<void>((resolve) => {
            w.release = resolve;
          });
        return invoke(cmd, args);
      };
    });
  });
  await page.goto("/");
  const area = page.locator(".surface");
  await expect(area).toHaveAttribute("data-visible", /^[1-9]/);
  const r = (await area.boundingBox())!;
  await page.mouse.dblclick(r.x + r.width / 2 + 30, r.y + r.height / 2 + 30);
  const body = page.getByLabel("Card text");
  await body.fill("last input");
  await page.evaluate(() => window.dispatchEvent(new Event("vkm-close")));
  await expect(page.locator(".note-footer")).toContainText("Saving");
  expect(
    await page.evaluate(() => Reflect.get(window, "quit")),
  ).toBeUndefined();
  await page.waitForFunction(() => !!Reflect.get(window, "release"));
  await page.evaluate(() => Reflect.get(window, "release")());
  await expect(body).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, "quit"))).toBe(true);
});
