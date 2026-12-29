/* global performance, document, WheelEvent, requestAnimationFrame */
import { preview } from "vite";
import process from "node:process";
import { chromium, expect } from "@playwright/test";
import { filesFixture } from "../tests/filesFixture.ts";
import { bookmarkFixture } from "../tests/bookmarkFixture.ts";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4181, strictPort: true },
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1180, height: 760 },
  });
  await page.addInitScript({
    content: `(${filesFixture})(2);(${bookmarkFixture})(10000,${process.argv.includes("--mixed")})`,
  });
  await page.goto("http://127.0.0.1:4181/");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Bookmarks").waitFor();
  const surface = page.locator(".surface");
  await surface.click({ position: { x: 50, y: 70 } });
  await surface.press("ArrowRight");
  await expect(surface).not.toHaveAttribute("data-visible", "0");
  await button("Bookmarks").click();
  await expect(page.locator(".link-image canvas")).toHaveCount(6);
  if (process.argv.includes("--screenshots")) {
    await page.screenshot({ path: "docs/screenshots/bookmarks-light.png" });
    await button("Close bookmarks").click();
    await button("Use dark theme").click();
    await button("Bookmarks").click();
    await expect(page.locator(".link-image canvas")).toHaveCount(6);
    await page.screenshot({ path: "docs/screenshots/bookmarks-dark.png" });
  }
  await page.locator(".link-card").first().click();
  const cdp = await page.context().newCDPSession(page);
  async function heap() {
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Runtime.getHeapUsage")).usedSize;
  }
  const before = await heap();
  for (let i = 0; i < 20; i++) {
    await button("Refresh metadata").click();
    await button("Cancel refresh").waitFor({ state: "detached" });
  }
  const after = await heap();
  await button("Refresh metadata").click();
  await button("Cancel refresh").waitFor();
  await button("Close bookmarks").click();
  const results = await page.evaluate(async () => {
    const el = document.querySelector(".surface");
    const frames = [],
      cost = [];
    let previous = performance.now();
    for (let i = 0; i < 60; i++) {
      el.dispatchEvent(
        new WheelEvent("wheel", {
          deltaX: i % 16 < 8 ? 15 : -15,
          cancelable: true,
          bubbles: true,
        }),
      );
      await new Promise(requestAnimationFrame);
      const now = performance.now();
      frames.push(now - previous);
      previous = now;
      cost.push(+el.dataset.cost);
    }
    const stats = (a) => {
      a.sort((a, b) => a - b);
      return { median: a[29], p95: a[56] };
    };
    return {
      visible: el.dataset.visible,
      frames: stats(frames),
      processing: stats(cost),
    };
  });
  process.stdout.write(JSON.stringify({ before, after, ...results }) + "\n");
} finally {
  await browser.close();
  await server.close();
}
