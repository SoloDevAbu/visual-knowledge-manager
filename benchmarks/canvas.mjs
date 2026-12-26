/* global document,requestAnimationFrame,WheelEvent */
import process from "node:process";
import { preview } from "vite";
import { chromium } from "@playwright/test";
import { profile } from "./composition.mjs";
import { canvasFixture } from "../tests/canvasFixture.ts";

// Sample the production bundle. The fixture computes only virtual page
// projections. SQLite is exercised separately in the spatial benchmark.
const server = await preview({
  build: { outDir: process.env.AUDIT_DIST || "dist" },
  preview: { host: "127.0.0.1", port: 4176, strictPort: true },
});
try {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    for (const [count, pitch, software] of [
      [1000, 84, false],
      [10000, 32, false],
      [100000, 84, false],
      [100000, 12, false],
      [100000, 12, true],
    ]) {
      const tracing = process.argv.includes("--trace");
      if (tracing && pitch !== 12) continue;
      const page = await browser.newPage({
        viewport: { width: 1100, height: 720 },
      });
      await page.addInitScript(canvasFixture, {
        count,
        pitch,
        software,
        offset: 1e11,
      });
      const cdp = await page.context().newCDPSession(page);
      async function heap() {
        await cdp.send("HeapProfiler.collectGarbage");
        return (await cdp.send("Runtime.getHeapUsage")).usedSize;
      }
      await page.goto("http://127.0.0.1:4176");
      const populated = ".drawing[data-renderer] canvas";
      await page.waitForSelector(populated);
      if (tracing) {
        await page.waitForFunction(
          () =>
            Number(document.querySelector(".surface").dataset.visible) > 2800,
        );
        await page.waitForTimeout(400);
        const renderer = await page
          .locator(".drawing")
          .getAttribute("data-renderer");
        const stages = await profile(page, cdp);
        process.stdout.write(JSON.stringify({ renderer, stages }) + "\n");
        await page.close();
        continue;
      }
      const initial = await heap();
      const result = await page.evaluate(async () => {
        const el = document.querySelector(".surface");
        const next = () =>
          new Promise((resolve) => requestAnimationFrame(resolve));
        const times = [],
          cost = [],
          visible = [],
          retained = [];
        let before = await next();
        for (let i = 0; i < 132; i++) {
          const sign = i % 60 < 30 ? 1 : -1;
          el.dispatchEvent(
            new WheelEvent("wheel", {
              deltaX: sign * 8,
              deltaY: i % 12 < 6 ? 2 : -2,
            }),
          );
          el.dispatchEvent(
            new WheelEvent("wheel", {
              ctrlKey: true,
              clientX: 640,
              clientY: 395,
              deltaY: i % 20 < 10 ? -1 : 1,
            }),
          );
          const time = await next();
          if (i >= 12) {
            times.push(time - before);
            cost.push(Number(el.dataset.cost));
            visible.push(Number(el.dataset.visible));
            retained.push(Number(el.dataset.retained));
          }
          before = time;
        }
        const stats = (a) => {
          a.sort((x, y) => x - y);
          return [a[59], a[113]].map((v) => Number(v.toFixed(2)));
        };
        if (Math.max(...retained) > 12000 || !Math.min(...visible))
          throw Error("Scene outside expected bounds");
        return {
          renderer: document.querySelector(".drawing").dataset.renderer,
          visible: [Math.min(...visible), Math.max(...visible)],
          peakRetained: Math.max(...retained),
          frames: stats(times),
          cpu: stats(cost),
          missed: times.reduce(
            (s, v) => s + Math.max(0, Math.round((v * 60) / 1000) - 1),
            0,
          ),
        };
      });
      const surface = page.locator(".surface");
      await page.waitForTimeout(400);
      const idle = await surface.getAttribute("data-frame");
      await page.waitForTimeout(500);
      if ((await surface.getAttribute("data-frame")) !== idle)
        throw Error("Idle redraw");
      for (let i = 0; i < 10; i++) {
        await page.getByRole("button", { name: "Overview" }).click();
        await page
          .getByRole("button", { name: "Spatial study", exact: true })
          .click();
        await page.waitForSelector(populated);
      }
      const reopened = await heap();
      await page.getByRole("button", { name: "Overview" }).click();
      if (await page.locator("canvas").count()) throw Error("Canvas leaked");
      const closed = await heap();
      process.stdout.write(
        JSON.stringify({
          chromium: browser.version(),
          count,
          pitch,
          ...result,
          initial,
          reopened,
          closed,
        }) + "\n",
      );
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
