/* global window,document,requestAnimationFrame,performance,WheelEvent */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { preview } from "vite";
import process from "node:process";
import { chromium, expect } from "@playwright/test";
import { filesFixture } from "../tests/filesFixture.ts";
import { previews } from "../tests/previewFixture.ts";

// Generate the two streams locally. FFmpeg is a benchmark-only command.
const dir = mkdtempSync("dist/sample-");
const run = (source, flags, type) =>
  execFileSync("ffmpeg", [
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    source,
    ...flags,
    dir + "/clip." + type,
  ]);
try {
  run("anullsrc=r=8000:cl=mono", ["-t", "1800", "-c:a", "pcm_u8"], "wav");
  run(
    "testsrc2=size=320x180:rate=5:duration=300",
    ["-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8"],
    "webm",
  );
  const server = await preview({
    preview: { host: "127.0.0.1", port: 4179, strictPort: true },
  });
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1100, height: 720 },
    });
    const cdp = await page.context().newCDPSession(page);
    async function heap() {
      await cdp.send("HeapProfiler.collectGarbage");
      return (await cdp.send("Runtime.getHeapUsage")).usedSize;
    }
    const results = { chromium: browser.version() };
    await page.addInitScript(filesFixture, 2);
    await page.goto("http://127.0.0.1:4179");
    await page.evaluate(previews, {
      large: true,
      media: dir.slice(4) + "/clip.",
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    await button("Assets").click();
    await page.getByText("North inlet.jpg").waitFor();
    results.before = await heap();
    async function start(name, selector) {
      const t = performance.now();
      await page.getByText(name, { exact: true }).click();
      await page.locator(selector).first().waitFor();
      results[name] ??= Math.round(performance.now() - t);
    }
    const close = () => button("Close preview").click();
    await start("Survey notes.pdf", ".pdf-text span");
    await page.getByLabel("Page number").fill("300");
    await page.getByLabel("Page number").press("Enter");
    await expect(page.getByLabel("Page 300", { exact: true })).toContainText(
      "Station 300",
    );
    results.pdfCanvases = await page.locator(".viewer canvas").count();
    results.pdfHeap = await heap();
    await close();
    await start("North inlet.jpg", ".photo-stage canvas[data-ready]");
    results.rasterHeap = await heap();
    await close();
    for (const name of ["Field journal.txt", "Stations.csv"]) {
      await start(name, ".doc-body");
      await button("Next section").click();
      await expect(button("Previous section")).toBeEnabled();
      await close();
    }
    for (const name of ["Tide recording.wav", "Walking route.webm"]) {
      await start(name, '[aria-label="Seek"]:enabled');
      await button("Play").click();
      const t = name.endsWith(".wav") ? 1500 : 246;
      await page.getByLabel("Seek").fill(String(t));
      await page.waitForFunction(
        (t) => document.querySelector("video").currentTime > t,
        t,
      );
      // The viewer is modal. Exercise the actual underlying canvas listener with
      // synthetic events to separate scheduling pressure from focus handling.
      results[name + " frames"] = await page.evaluate(async () => {
        const el = document.querySelector(".surface");
        const times = [];
        let before = performance.now();
        const frame = el.dataset.frame;
        const player = document.querySelector("video");
        const began = player.currentTime;
        for (let i = 0; i < 60; i++) {
          el.dispatchEvent(
            new WheelEvent("wheel", { deltaX: i < 30 ? 10 : -10 }),
          );
          const now = await new Promise((resolve) =>
            requestAnimationFrame(resolve),
          );
          times.push(now - before);
          before = now;
        }
        times.sort((a, b) => a - b);
        if (frame === el.dataset.frame || player.currentTime <= began)
          throw Error("No simultaneous render/playback");
        return [times[30], times[57]];
      });
      await close();
    }
    for (let j = 0; j < 2; j++) {
      for (let i = 0; i < 10; i++) {
        await page.getByText("Field journal.txt", { exact: true }).click();
        await page.locator(".doc-body").waitFor();
        await button("Next asset").click();
        await expect(page.locator(".doc-body")).toContainText("quality");
        await close();
      }
      results["heapAfter" + (j + 1) * 10] = await heap();
    }
    const cycles = [];
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      for (const [name, selector] of [
        ["Survey notes.pdf", ".pdf-text span"],
        ["North inlet.jpg", ".photo-stage canvas[data-ready]"],
        ["Tide recording.wav", '[aria-label="Seek"]:enabled'],
        ["Walking route.webm", '[aria-label="Seek"]:enabled'],
      ]) {
        await start(name, selector);
        await close();
      }
      cycles.push(performance.now() - t);
    }
    cycles.sort((a, b) => a - b);
    results.cycleMs = [cycles[2], cycles[4]];
    results.afterMultimedia = await heap();
    results.transfer = await page.evaluate(() => window.metrics);
    await expect(page.locator(".viewer,video")).toHaveCount(0);
    process.stdout.write(JSON.stringify(results) + "\n");
  } finally {
    await browser.close();
    await server.close();
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
