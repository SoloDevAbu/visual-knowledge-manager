/* global document,requestAnimationFrame,PointerEvent,KeyboardEvent,performance */
import process from "node:process";
import { preview } from "vite";
import { chromium } from "@playwright/test";
import { canvasFixture } from "../tests/canvasFixture.ts";
const server = await preview({
  build: { outDir: process.env.AUDIT_DIST || "dist" },
  preview: { host: "127.0.0.1", port: 4177, strictPort: true },
});
try {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    for (const [count, pitch, zoom = 1, grouped = false, software = false] of [
      ...(process.env.AUDIT_ONLY
        ? []
        : [
            [1000, 200],
            [10000, 160],
            [100000, 140],
            [100000, 140, 0.09],
          ]),
      [1000, 160, 0.65, true],
      [1000, 160, 0.65, true, true],
      [100000, 140, 1, false, true],
    ]) {
      const page = await browser.newPage({
        viewport: { width: 1100, height: 720 },
      });
      await page.addInitScript(canvasFixture, {
        count,
        pitch,
        zoom,
        editing: true,
        grouped,
        software,
        offset: 1e11,
      });
      await page.addInitScript(() => {
        globalThis.stats = {
          measures: 0,
          chunks: 0,
          clearPixels: 0,
          glBytes: 0,
        };
        const proto = globalThis.CanvasRenderingContext2D.prototype;
        const measure = proto.measureText,
          clear = proto.clearRect;
        proto.measureText = function (...args) {
          globalThis.stats.measures++;
          return measure.apply(this, args);
        };
        proto.clearRect = function (...args) {
          globalThis.stats.clearPixels += args[2] * args[3];
          return clear.apply(this, args);
        };
        const gl = globalThis.WebGL2RenderingContext.prototype,
          allocate = gl.bufferData;
        gl.bufferData = function (...args) {
          globalThis.stats.glBytes += args[1].byteLength ?? args[1];
          return allocate.apply(this, args);
        };
      });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      const task = async () =>
        (await cdp.send("Performance.getMetrics")).metrics.find(
          (m) => m.name === "TaskDuration",
        ).value;
      async function heap() {
        await cdp.send("HeapProfiler.collectGarbage");
        return (await cdp.send("Runtime.getHeapUsage")).usedSize;
      }
      await page.goto("http://127.0.0.1:4177");
      const surface = page.locator(".surface");
      await page.waitForSelector(".drawing canvas");
      await page.waitForTimeout(250);
      if (zoom < 1 && !grouped)
        await page.waitForFunction(
          () => +document.querySelector(".surface").dataset.visible > 2800,
        );
      const initial = await heap(),
        startTask = await task();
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
        (n) => +document.querySelector(".surface").dataset.selected === n,
        grouped ? count : 1,
      );
      const drag = await page.evaluate(
        async ({ x, y }) => {
          const el = document.querySelector(".surface");
          const next = () =>
            new Promise((resolve) => requestAnimationFrame(resolve));
          let prev = await next();
          const base = el.dataset.frame,
            before = { ...globalThis.stats };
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
            dragMeasures: globalThis.stats.measures - before.measures,
            dragCleared: globalThis.stats.clearPixels - before.clearPixels,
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
      const midway = await heap();
      if (grouped)
        await page.evaluate(async () => {
          const el = document.querySelector(".surface");
          for (let i = 0; i < 120; i++) {
            el.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "g",
                ctrlKey: true,
                shiftKey: i % 2 === 0,
              }),
            );
            await new Promise((resolve) => requestAnimationFrame(resolve));
            if (+el.dataset.edits !== 62 + i) throw Error("Group cycle failed");
          }
        });
      const taskSeconds = (await task()) - startTask,
        beforeGC = (await cdp.send("Runtime.getHeapUsage")).usedSize;
      const counters = await page.evaluate(() => ({
        ...globalThis.stats,
        chunks: globalThis.chunks,
      }));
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
        JSON.stringify({
          count,
          grouped,
          midway,
          taskSeconds,
          beforeGC,
          ...counters,
          ...drag,
          ...cycles,
          initial,
          after,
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
