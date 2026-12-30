/* global window, document, requestAnimationFrame, performance, PointerEvent, WheelEvent */
import { preview } from "vite";
import process from "node:process";
import { chromium, expect } from "@playwright/test";
import { canvasFixture } from "../tests/canvasFixture.ts";

const server = await preview({
  preview: { host: "127.0.0.1", port: 4194, strictPort: true },
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
const url = "http://127.0.0.1:4194";
const stats = (values) =>
  [0.5, 0.95].map(
    (q) =>
      +values.sort((a, b) => a - b)[Math.floor(values.length * q)].toFixed(3),
  );
const report = (value) => process.stdout.write(JSON.stringify(value) + "\n");

async function sketch() {
  const offset = process.argv.includes("--screenshots") ? 165 : 0;
  const p = await browser.newPage({
    viewport: { width: 1320 + offset, height: 840 },
  });
  const button = (name) => p.getByRole("button", { name, exact: true });
  await p.goto(url);
  await p.getByRole("textbox").fill("Atelier");
  await button("Create workspace").click();
  await button("New board").click();
  const field = p.getByRole("dialog").getByRole("textbox");
  await field.fill("Prototype");
  await field.press("Enter");
  await button("Pen").waitFor();
  const s = p.locator(".surface"),
    b = await s.boundingBox();
  const move = (x, y) => p.mouse.move(b.x + x + offset, b.y + y);
  let edits = 0;
  async function draw(name, x, y, u, v, text) {
    if (name !== "Sticky note") await button("Shapes").click();
    await button(name).click();
    await move(x, y);
    await p.mouse.down();
    await move(u, v);
    await p.mouse.up();
    await expect(s).toHaveAttribute("data-edits", String(++edits));
    if (text) {
      await s.dblclick({
        position: { x: (x + u) / 2 + offset, y: (y + v) / 2 },
      });
      await p.getByLabel("Card text").fill(text);
      await button("Save").click();
      await expect(s).toHaveAttribute("data-edits", String(++edits));
    }
  }
  if (process.argv.includes("--screenshots")) {
    await draw("Rounded rectangle", 142, 164, 340, 268, "Interview");
    await draw("Diamond", 426, 123, 636, 306, "Test?");
    await draw("Rounded rectangle", 730, 164, 922, 268, "Prototype");
    await draw("Arrow", 370, 216, 396, 216);
    await draw("Arrow", 668, 216, 700, 216);
    await draw(
      "Sticky note",
      420,
      370,
      642,
      524,
      "Check assumptions\nwith three participants",
    );
    await button("Pen").click();
    await move(827, 286);
    await p.mouse.down();
    for (let i = 0; i <= 45; i++)
      await move(827 - i * 3, 286 + Math.sin(i / 29) * 153);
    await move(707, 417);
    await move(692, 439);
    await move(717, 453);
    await p.mouse.up();
    await expect(s).toHaveAttribute("data-edits", String(++edits));
    await button("Highlighter").click();
    await move(176, 242);
    await p.mouse.down();
    await move(303, 240);
    await p.mouse.up();
    await expect(s).toHaveAttribute("data-edits", String(++edits));
    await button("Shapes").click();
    await p.screenshot({ path: "docs/screenshots/drawing.png" });
    await p.close();
    return;
  }
  await button("Pen").click();
  const cdp = await p.context().newCDPSession(p);
  async function heap() {
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Runtime.getHeapUsage")).usedSize;
  }
  const memory = [await heap()],
    commits = [],
    input = [],
    frames = [];
  for (let i = 0; i < 120; i++) {
    const x = 180 + (i % 8) * 100,
      y = 100 + Math.floor(i / 8) * 31;
    await move(x, y);
    await p.mouse.down();
    const timings = await s.evaluate(
      async (node, { x, y, slices }) => {
        const duration = [],
          frames = [];
        let prev = performance.now();
        for (let turn = 0; turn < slices; turn++) {
          const t = performance.now();
          for (let j = 0; j < 48; j++) {
            const f = (turn * 48 + j) / (slices * 48);
            node.dispatchEvent(
              new PointerEvent("pointermove", {
                pointerId: 1,
                pointerType: "pen",
                pressure: 0.2 + 0.65 * f,
                clientX: x + 90 * f,
                clientY: y + 12 * Math.sin(f * Math.PI * 6),
                bubbles: true,
              }),
            );
          }
          duration.push(performance.now() - t);
          const frame = await new Promise(requestAnimationFrame);
          if (turn) frames.push(frame - prev);
          prev = frame;
        }
        return { duration, frames };
      },
      { x: x + b.x, y: y + b.y, slices: i % 10 === 0 ? 12 : 1 },
    );
    input.push(...timings.duration);
    frames.push(...timings.frames);
    await move(x + 90, y);
    await p.mouse.up();
    await expect(s).toHaveAttribute("data-edits", String(++edits));
    commits.push(Number(await s.getAttribute("data-commit")));
  }
  await expect(s).toHaveAttribute("data-visible", "120");
  await expect(p.locator(".draw-preview")).toHaveCount(0);
  memory.push(await heap());
  for (let i = 0; i < 10; i++) {
    await button("Overview").click();
    await expect(p.locator(".draw-dock")).toHaveCount(0);
    await button("Prototype").first().click();
    await expect(s).toHaveAttribute("data-visible", "120");
  }
  memory.push(await heap());
  report({
    strokes: edits,
    input48SamplesMs: stats(input),
    frameMs: stats(frames),
    commitMs: stats(commits),
    heapBeforeAfterTenReopens: memory,
  });
  await p.close();
}

function mixed() {
  window.__VKM_ADVANCED_TEST__ = true;
  const ipc = window.__TAURI_INTERNALS__,
    invoke = ipc.invoke;
  const points = Array.from({ length: 24 }, (_, i) => [
    150 + i * 160,
    Math.round(2050 + 1100 * Math.sin(i / 2)),
    2048,
  ]).flat();
  ipc.invoke = async (cmd, args) => {
    if (cmd === "graph") return [];
    const data = await invoke(cmd, args);
    if (cmd === "storage" && JSON.parse(args.request).op === "viewport")
      for (const p of data) {
        if (p.z % 4 === 3) continue;
        p.style = 1;
        p.card.text = "";
        p.vector = {
          kind: p.z % 4 === 2 ? "ellipse" : "pen",
          color: "#198673",
          fill: "#b4e4da",
          angle: 0,
          dash: 0,
          width: 2,
          opacity: 95,
          ...(p.z % 4 === 2 ? {} : { points: [...points] }),
        };
      }
    return data;
  };
}
async function dense(count) {
  const page = await browser.newPage({
    viewport: { width: 1260, height: 800 },
  });
  await page.addInitScript({
    content: `(${canvasFixture})({count:${count},pitch:25,editing:true});(${mixed})()`,
  });
  await page.goto(url);
  await page.locator(".draw-dock").waitFor();
  await page.waitForFunction(
    () => Number(document.querySelector(".surface")?.dataset.visible) > 900,
  );
  const { cost, frames, visible } = await page.evaluate(async () => {
    const s = document.querySelector(".surface"),
      cost = [],
      frames = [];
    let previous = await new Promise(requestAnimationFrame);
    for (let i = 0; i < 50; i++) {
      s.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          deltaX: Math.sin(i / 5) * 7,
          deltaY: 3,
        }),
      );
      const now = await new Promise(requestAnimationFrame);
      frames.push(now - previous);
      previous = now;
      cost.push(Number(s.dataset.cost));
    }
    return { cost, frames, visible: Number(s.dataset.visible) };
  });
  report({
    count,
    storedStrokes: count / 2,
    visible,
    frameMs: stats(frames),
    submissionMs: stats(cost),
  });
  await page.close();
}
try {
  await sketch();
  if (!process.argv.includes("--screenshots"))
    for (const count of [10000, 100000]) await dense(count);
} finally {
  await browser.close();
  await server.close();
}
