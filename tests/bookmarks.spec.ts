import { test, expect, type Page } from "@playwright/test";
import { filesFixture } from "./filesFixture";
import { bookmarkFixture } from "./bookmarkFixture";
const button = (p: Page, name: string) =>
  p.getByRole("button", { name, exact: true });
async function start(p: Page) {
  await p.addInitScript(filesFixture, 2);
  await p.goto("/");
  await button(p, "Import files").waitFor();
  await p.evaluate(bookmarkFixture, 0);
  return p.locator(".surface");
}
test("offline URL paste, duplicate, bookmark references and undo", async ({
  page: p,
  context,
  baseURL,
}) => {
  // Offline alone blocks delivery but would mask an attempted request.
  const outside: string[] = [];
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (["http:", "https:"].includes(url.protocol) && url.origin !== baseURL)
      outside.push(request.resourceType());
  });
  const surface = await start(p);
  await p.route("**/assets/*", (r) =>
    r.fulfill({ path: "dist" + new URL(r.request().url()).pathname }),
  );
  await context.setOffline(true);
  const paste = (text: string) =>
    surface.evaluate((s, text) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      s.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, text);
  await paste("Look at https://example.org");
  await paste("javascript:alert(1)");
  await expect(p.getByRole("dialog")).toHaveCount(0);
  await paste("https://example.org/?key=1#map");
  await expect(p.getByLabel("Website URL")).toHaveValue(
    "https://example.org/?key=1#map",
  );
  await button(p, "Save to board").click();
  await expect(surface).toHaveAttribute("data-visible", "1");
  await surface.press("Control+d");
  await expect(surface).toHaveAttribute("data-visible", "2");
  await surface.press("Control+z");
  await expect(surface).toHaveAttribute("data-visible", "1");
  await surface.press("Control+Shift+z");
  await expect(surface).toHaveAttribute("data-visible", "2");
  await surface.press("Control+c");
  await surface.press("Control+v");
  await expect(surface).toHaveAttribute("data-visible", "3");
  const edits = await p.evaluate(() => window.fileTest.edits.flat());
  expect(new Set(edits.map((e) => e.item)).size).toBe(1);
  expect(edits.every((e) => !e.card && e.item_revision === 1)).toBe(true);
  await paste("https://example.org/?key=1#map");
  await button(p, "Save to board").click();
  await button(p, "Use existing bookmark").click();
  await expect(surface).toHaveAttribute("data-visible", "4");
  await expect
    .poll(() => p.evaluate(() => Reflect.get(window, "bookmarkState").requests))
    .toBe(0);
  expect(outside).toEqual([]);
});
test("simulated URI drop and contextual editing keep the website inert", async ({
  page: p,
}) => {
  const surface = await start(p);
  await surface.evaluate((s) => {
    const data = new DataTransfer();
    data.setData("text/uri-list", "# web\r\nhttps://example.org/page");
    const rect = s.getBoundingClientRect();
    s.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: data,
        clientX: rect.x + 230,
        clientY: rect.y + 210,
      }),
    );
  });
  await button(p, "Save to board").click();
  await expect(surface).toHaveAttribute("data-visible", "1");
  await surface.dblclick({ position: { x: 230, y: 210 } });
  await expect(button(p, "Open website")).toBeVisible();
  await button(p, "Close bookmarks").click();
  await surface.click({ position: { x: 480, y: 360 }, button: "right" });
  await p.getByRole("dialog").getByText("New bookmark").click();
  await expect(p.getByLabel("Website URL")).toBeVisible();
});
test("library, privacy choice, refresh cancellation and cached pictures", async ({
  page: p,
}) => {
  await start(p);
  await button(p, "Bookmarks").click();
  await expect(p.locator(".link-image canvas").first()).toBeVisible();
  await button(p, "List view").click();
  await p.getByLabel("Filter bookmarks").fill("Coastal atlas");
  await expect(p.locator(".link-card")).toHaveCount(2);
  await button(p, "Metadata off").click();
  await p.getByLabel("Automatically retrieve website metadata").check();
  await button(p, "Back to bookmarks").click();
  await button(p, "Metadata on").waitFor();
  await p.locator(".link-card").first().click();
  await button(p, "Refresh metadata").click();
  await button(p, "Cancel refresh").click();
  await expect(p.getByText(/Refresh cancelled/)).toBeVisible();
  await button(p, "Add to board").click();
  await expect(p.locator(".surface")).toHaveAttribute("data-visible", "1");
});

test("a fresh card copy wins without writing to the OS clipboard, then a native copy restores URL paste", async ({
  page,
}) => {
  const surface = await start(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: () => {
          Reflect.set(window, "attemptedWrite", true);
          return new Promise(() => {});
        },
      },
    });
  });
  await button(page, "New bookmark").click();
  await page.getByLabel("Website URL").fill("https://example.org/one");
  await button(page, "Save to board").click();
  await expect(surface).toHaveAttribute("data-visible", "1");
  await surface.press("Control+c");
  await surface.press("Control+v");
  await expect(surface).toHaveAttribute("data-visible", "2");
  expect(
    await page.evaluate(() => Reflect.get(window, "attemptedWrite")),
  ).toBeUndefined();
  await surface.evaluate((el) => {
    document.dispatchEvent(new ClipboardEvent("copy"));
    const key = new KeyboardEvent("keydown", {
      ctrlKey: true,
      key: "v",
      cancelable: true,
      bubbles: true,
    });
    if (!el.dispatchEvent(key)) throw Error("Native paste shortcut blocked");
    const data = new DataTransfer();
    data.setData("text/plain", "https://example.org/two");
    el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(page.getByLabel("Website URL")).toHaveValue(
    "https://example.org/two",
  );
  await expect(surface).toHaveAttribute("data-visible", "2");
});
