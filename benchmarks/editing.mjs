/* global document,requestAnimationFrame,PointerEvent,KeyboardEvent,performance */
import process from "node:process";
import { preview } from "vite";
import { chromium } from "@playwright/test";
import { canvasFixture } from "../tests/canvasFixture.ts";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4177, strictPort: true },
});
try {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    for (const [count, pitch, zoom = 1] of [
      [1000, 200],
      [10000, 160],
      [100000, 140],
      [100000, 140, 0.09],
    ]) {
      const page = await browser.newPage({
        viewport: { width: 1100, height: 720 },
      });
      await page.addInitScript(canvasFixture, {
        count,
        pitch,
        zoom,
        editing: true,
        offset: 1e11,
      });
      const cdp = await page.context().newCDPSession(page);
      async function heap() {
        await cdp.send("HeapProfiler.collectGarbage");
        return (await cdp.send("Runtime.getHeapUsage")).usedSize;
      }
      await page.goto("http://127.0.0.1:4177");
      const surface = page.locator(".surface");
      await page.waitForSelector(".drawing canvas");
      await page.waitForTimeout(250);
      if (zoom < 1)
        await page.waitForFunction(
          () => +document.querySelector(".surface").dataset.visible > 2800,
        );
      const initial = await heap();
      const box = await surface.boundingBox(),
        cols = Math.ceil(Math.sqrt(count));
      const x = box.x + box.width / 2 + pitch * zoom * (0.36 - (cols % 2) / 2),
        y =
          box.y +
          box.height / 2 +
          pitch * zoom * (0.27 - (Math.ceil(count / cols) % 2) / 2);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 6, y + 4);
      await page.waitForFunction(
        () => document.querySelector(".surface").dataset.selected === "1",
      );
      const drag = await page.evaluate(
        async ({ x, y }) => {
          const el = document.querySelector(".surface");
          const next = () =>
            new Promise((resolve) => requestAnimationFrame(resolve));
          let prev = await next();
          const base = el.dataset.frame;
          const frames = [],
            input = [];
          const stats = (a) => {
            a.sort((a, b) => a - b);
            return [a[29], a[56]].map((n) => Number(n.toFixed(2)));
          };
          for (let i = 0; i < 68; i++) {
            const start = performance.now();
            el.dispatchEvent(
              new PointerEvent("pointermove", {
                pointerId: 1,
                buttons: 1,
                clientX: x + 8 + (i % 20) * 2,
                clientY: y + 8 + (i % 9),
              }),
            );
            const now = await next();
            if (i >= 8) {
              frames.push(now - prev);
              input.push(performance.now() - start);
            }
            prev = now;
          }
          if (el.dataset.frame !== base)
            throw Error("Static batch rebuilt during drag");
          if (el.dataset.edits) throw Error("Committed during drag");
          return {
            renderer: document.querySelector(".drawing").dataset.renderer,
            frames: stats(frames),
            inputToPreview: stats(input),
            missed: frames.reduce(
              (n, v) => n + Math.max(0, Math.round((v * 60) / 1000) - 1),
              0,
            ),
          };
        },
        { x, y },
      );
      await page.mouse.up();
      await page.waitForFunction(
        () => document.querySelector(".surface").dataset.edits === "1",
      );
      const cycles = await page.evaluate(async () => {
        const el = document.querySelector(".surface"),
          latency = [];
        for (let i = 0; i < 60; i++) {
          el.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: i % 2 ? "z" : "ArrowRight",
              ctrlKey: i % 2 === 1,
            }),
          );
          await new Promise((resolve) => requestAnimationFrame(resolve));
          if (+el.dataset.edits !== i + 2) throw Error("Failed edit cycle");
          latency.push(+el.dataset.commit);
        }
        latency.sort((a, b) => a - b);
        return {
          visible: +el.dataset.visible,
          ack: [latency[29], latency[56]].map((n) => Number(n.toFixed(3))),
        };
      });
      const after = await heap();
      await page.waitForTimeout(300);
      const idle = await surface.getAttribute("data-frame");
      await page.waitForTimeout(500);
      if ((await surface.getAttribute("data-frame")) !== idle)
        throw Error("Idle redraw");
      await page.getByRole("button", { name: "Overview" }).click();
      if (await page.locator("canvas").count()) throw Error("Canvas leak");
      const closed = await heap();
      process.stdout.write(
        JSON.stringify({ count, ...drag, ...cycles, initial, after, closed }) +
          "\n",
      );
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
