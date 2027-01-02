import { test, expect, type Page } from "@playwright/test";
import { filesFixture } from "./filesFixture";
import { previews } from "./previewFixture";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
async function start(p: Page, broken = false) {
  await p.addInitScript(filesFixture, 2);
  await p.goto("/");
  await p.evaluate(previews, { broken });
  await button(p, "Assets").click();
  await expect(p.getByText("North inlet.jpg")).toBeVisible();
}
test("raster transforms, quick preview, asset navigation and cleanup", async ({
  page: p,
}) => {
  await start(p);
  const image = p.getByRole("button", { name: /North inlet.jpg/ });
  await image.press("Space");
  const canvas = p.locator(".viewer canvas[data-ready]");
  await expect(canvas).toBeVisible();
  await button(p, "Actual size").click();
  const before = await canvas.boundingBox();
  await button(p, "Rotate clockwise").click();
  expect((await canvas.boundingBox())!.width).toBe(before!.height);
  await canvas.hover();
  await p.mouse.wheel(0, -130);
  await expect(p.locator(".viewer output")).not.toHaveText("100%");
  await button(p, "Expand preview").click();
  await expect(p.locator(".viewer")).toHaveAttribute("data-wide", "true");
  await button(p, "Fullscreen").click();
  await button(p, "Exit fullscreen").click();
  await button(p, "Next asset").click();
  await expect(p.locator(".viewer video")).toHaveJSProperty("paused", true);
  await expect(p.getByLabel("Seek")).toBeEnabled();
  await button(p, "Play").click();
  await expect(button(p, "Pause")).toBeVisible();
  await p.getByLabel("Seek").press("End");
  await expect(p.locator(".viewer video")).toHaveJSProperty("currentTime", 30);
  await p.getByLabel("Playback speed").selectOption("1.5");
  await expect(p.locator(".viewer video")).toHaveJSProperty(
    "playbackRate",
    1.5,
  );
  await p.keyboard.press("Escape");
  await expect(p.locator(".viewer")).toHaveCount(0);
  expect(await p.evaluate(() => Reflect.get(window, "metrics").released)).toBe(
    2,
  );
});
test("offline PDF worker, selectable text, search, rotation and bounded pages", async ({
  page: p,
  context,
}) => {
  await start(p);
  await p.route(/^http:\/\/127\.0\.0\.1:4173\/assets\/[\w.-]+$/, (r) =>
    r.fulfill({ path: "dist" + new URL(r.request().url()).pathname }),
  );
  await context.setOffline(true);
  await p.getByText("Survey notes.pdf").dblclick();
  const text = p.locator(".pdf-text");
  await expect(text.first()).toContainText("Shoreline survey");
  await p.getByLabel("Find in PDF").fill("lighthouse");
  await button(p, "Find next").click();
  await expect(p.getByText("Found on page 20")).toBeVisible();
  await expect(p.getByLabel("Page number")).toHaveValue("20");
  await p.getByLabel("Page number").fill("300");
  await p.getByLabel("Page number").press("Enter");
  await expect(p.getByLabel("Page 300", { exact: true })).toContainText(
    "Station 300",
  );
  await button(p, "Fit width").click();
  await button(p, "Rotate clockwise").click();
  await expect(
    p.locator(".pdf-text[data-main-rotation='90']").first(),
  ).toBeVisible();
  expect(await p.locator(".viewer canvas").count()).toBeLessThan(22);
  await p.keyboard.press("Escape");
  await expect(p.locator(".pdf-page")).toHaveCount(0);
});
test("plain text sections, inert Markdown, CSV and fallback", async ({
  page: p,
}) => {
  await start(p);
  await p.evaluate(() => {
    const terminate = Worker.prototype.terminate;
    Worker.prototype.terminate = function () {
      Reflect.set(window, "workerStopped", true);
      terminate.call(this);
    };
  });
  await p.getByText("Stations.csv").click();
  await expect(p.locator(".viewer td").nth(3)).toHaveText("North, inlet");
  await button(p, "Next asset").click();
  await expect(p.locator(".viewer article")).toContainText("<script>");
  await expect(p.locator(".viewer script")).toHaveCount(0);
  await button(p, "Next asset").click();
  await expect(p.locator(".doc-body")).toContainText("水");
  await button(p, "Next section").click();
  await expect(button(p, "Previous section")).toBeEnabled();
  await button(p, "Next asset").click();
  await expect(p.locator(".doc-body")).toContainText("quality");
  await button(p, "Next asset").click();
  await expect(p.getByRole("alert")).toContainText("PDF");
  expect(await p.evaluate(() => Reflect.get(window, "workerStopped"))).toBe(
    true,
  );
  await p.keyboard.press("Escape");
  await p.getByText("Contact sheets.zip").click();
  await expect(p.getByText(/Preview unavailable/)).toBeVisible();
});
test("changed file blocks delivery", async ({ page: p }) => {
  await start(p, true);
  await p.getByText("North inlet.jpg").click();
  await expect(p.getByRole("alert")).toContainText("file changed");
  expect(await p.evaluate(() => Reflect.get(window, "metrics").requested)).toBe(
    0,
  );
});

test("VP8 video starts paused, releases its source and revokes on navigation", async ({
  page: p,
}) => {
  await start(p);
  await p.route("**/clip.webm", (r) =>
    r.fulfill({ path: "tests/fixtures/teal.webm", contentType: "video/webm" }),
  );
  await p.getByText("Walking route.webm").click();
  const video = p.locator(".viewer video");
  await expect(p.getByLabel("Seek")).toBeEnabled();
  await expect(video).toHaveJSProperty("paused", true);
  const held = await video.elementHandle();
  await button(p, "Play").click();
  await expect(button(p, "Pause")).toBeVisible();
  await button(p, "Mute").click();
  await expect(video).toHaveJSProperty("muted", true);
  await button(p, "Next asset").click();
  await expect(p.locator(".doc-body")).toBeVisible();
  expect(
    await held!.evaluate(
      (el) => (el as HTMLVideoElement).paused && !el.hasAttribute("src"),
    ),
  ).toBe(true);
  expect(await p.evaluate(() => Reflect.get(window, "metrics").released)).toBe(
    1,
  );
});
test("selected card Space and double click preserve management and pan gestures", async ({
  page: p,
}) => {
  await p.addInitScript(filesFixture, 1);
  await p.goto("/");
  await p.evaluate(previews, { pages: 8 });
  await button(p, "Import files").click();
  const surface = p.locator(".surface");
  await expect(surface).toHaveAttribute("data-selected", "1");
  await surface.press("Space");
  await expect(p.locator(".pdf-text span").first()).toBeVisible();
  await p.keyboard.press("Escape");
  await surface.dblclick();
  await expect(button(p, "File details")).toBeVisible();
  await button(p, "File details").click();
  await expect(p.getByLabel("Display name")).toHaveValue("Survey notes.pdf");
  await button(p, "Close assets").click();
  await surface.focus();
  await p.keyboard.down("Space");
  await surface.hover();
  await p.mouse.down();
  await p.mouse.move(500, 340);
  await p.mouse.up();
  await p.keyboard.up("Space");
  await expect(p.locator("dialog[open]")).toHaveCount(0);
});

test("small verified media falls back when a webview rejects the scheme", async ({
  page: p,
}) => {
  await p.addInitScript(filesFixture, 1);
  await p.goto("/");
  await p.evaluate(previews, { media: "/denied." });
  await p.route("**/denied.wav", (route) => route.fulfill({ status: 403 }));
  await button(p, "Assets").click();
  await p.getByText("Tide recording.wav").click();
  await expect(p.getByLabel("Seek")).toBeEnabled();
  await expect(p.locator(".viewer video")).toHaveAttribute("src", /^blob:/);
  await expect(p.locator(".viewer video")).toHaveJSProperty("paused", true);
  const url = await p.locator(".viewer video").getAttribute("src");
  await button(p, "Close preview").click();
  await expect(p.locator(".viewer")).toHaveCount(0);
  expect(
    await p.evaluate(
      (u) =>
        fetch(u!).then(
          () => false,
          () => true,
        ),
      url,
    ),
  ).toBe(true);
});

test("compact asset rows contain their thumbnail, filename and metadata", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 480 });
  await start(page);
  for (const mode of ["grid", "list"]) {
    await button(page, "Asset " + mode).click();
    const cards = page.locator(".asset-" + mode + " button");
    expect(await cards.count()).toBeGreaterThan(4);
    expect(
      await cards.evaluateAll((rows) =>
        rows.every((row) => {
          const rect = row.getBoundingClientRect();
          return Array.from(row.children).every((child) => {
            const cell = child.getBoundingClientRect();
            return (
              cell.top >= rect.top &&
              cell.bottom <= rect.bottom &&
              cell.left >= rect.left &&
              cell.right <= rect.right
            );
          });
        }),
      ),
      mode,
    ).toBe(true);
    await cards.last().focus();
    await expect(cards.last()).toBeInViewport();
  }
});
