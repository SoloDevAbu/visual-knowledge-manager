/* global window,requestAnimationFrame,performance */
import { preview } from "vite";
import process from "node:process";
import { chromium, expect } from "@playwright/test";
import { filesFixture } from "../tests/filesFixture.ts";
import { previews } from "../tests/previewFixture.ts";
import { annotationFixture } from "../tests/annotationFixture.ts";

const shots = process.argv.includes("--screenshots");
const server = await preview({
  build: { outDir: process.env.ANNOTATION_DIST ?? "dist" },
  preview: { host: "127.0.0.1", port: 4194, strictPort: true },
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
const stats = (times) =>
  [0.5, 0.95].map(
    (q) =>
      Math.round(
        times.sort((a, b) => a - b)[Math.floor(q * times.length)] * 10,
      ) / 10,
  );
try {
  const p = await browser.newPage({ viewport: { width: 1300, height: 900 } });
  const cdp = await p.context().newCDPSession(p);
  async function heap() {
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Runtime.getHeapUsage")).usedSize;
  }
  await p.addInitScript(filesFixture, 2);
  await p.addInitScript(() =>
    Reflect.set(window, "__VKM_ADVANCED_TEST__", true),
  );
  await p.goto("http://127.0.0.1:4194/");
  await p.evaluate(previews, { pages: 350 });
  await p.evaluate(annotationFixture, shots ? 0 : 200);
  const button = (name) => p.getByRole("button", { name, exact: true });
  await button("Assets").click();
  await p.getByText("Survey notes.pdf").click();
  await button("Annotate").click();
  const canvas = (page) =>
    p.getByLabel("Annotations on page " + page, { exact: true });
  const target = canvas(1);
  await expect(target).toBeVisible();
  async function draw(x, y, a, b) {
    const box = await target.boundingBox();
    await p.mouse.move(box.x + x * box.width, box.y + y * box.height);
    await p.mouse.down();
    await p.mouse.move(box.x + a * box.width, box.y + b * box.height, {
      steps: shots ? 10 : 2,
    });
    await p.mouse.up();
  }
  if (shots) {
    const tool = p.getByLabel("Annotation tool");
    await tool.selectOption("highlighter");
    await draw(0.075, 0.395, 0.82, 0.395);
    await tool.selectOption("ellipse");
    await draw(0.43, 0.55, 0.61, 0.66);
    await tool.selectOption("arrow");
    await draw(0.73, 0.512, 0.59, 0.567);
    await tool.selectOption("sticky");
    await p.getByLabel("Annotation text").fill("Compare high tide");
    await draw(0.6, 0.458, 0.913, 0.51);
    await expect(target).toHaveAttribute("data-count", "4");
    await tool.selectOption("select");
    await p.screenshot({ path: "docs/screenshots/annotations.png" });
  } else {
    const before = await heap(),
      edits = [],
      turns = [];
    const frame = () =>
      p.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
    for (let i = 0; i < 90; i++) {
      const t = performance.now();
      await draw(0.05, 0.1 + 0.008 * i, 0.9, 0.1 + 0.008 * i);
      await expect(target).toHaveAttribute("data-count", String(i + 201));
      edits.push(performance.now() - t);
    }
    const afterEdits = await heap();
    for (let i = 1; i <= 20; i++) {
      const n = i * 17,
        start = performance.now();
      const field = p.getByLabel("Page number");
      await field.fill(String(n));
      await field.press("Enter");
      await expect(canvas(n)).toHaveAttribute("data-count", "200");
      await frame();
      turns.push(performance.now() - start);
    }
    const live = await p.locator(".markup-layer canvas").count();
    await button("Close preview").click();
    await expect(p.locator(".markup-layer")).toHaveCount(0);
    await expect.poll(() => p.workers().length).toBe(0);
    process.stdout.write(
      JSON.stringify({
        editMs: stats(edits),
        turnMs: stats(turns),
        live,
        before,
        afterEdits,
        closed: await heap(),
      }) + "\n",
    );
  }
} finally {
  await browser.close();
  await server.close();
}
