/* global window, performance, requestAnimationFrame */
import process from "node:process";
import { mkdir } from "node:fs/promises";
import { preview } from "vite";
import { chromium, expect } from "@playwright/test";
import { canvasFixture } from "../tests/canvasFixture.ts";

// Keep this fixture outside the app. Native image encoding is profiled
// separately. Count exact ordered bytes without accumulating the image.
function stress() {
  const ipc = window.__TAURI_INTERNALS__,
    invoke = ipc.invoke;
  const stats = (window.exportStats = {
    bytes: 0,
    chunks: 0,
    maxChunk: 0,
    cancelled: 0,
    finished: 0,
    queries: 0,
  });
  const frames = Array.from({ length: 12 }, (_, id) => ({
    id: String(id),
    item: String(id),
    x: (id % 4) * 2000 - 24000,
    y: Math.floor(id / 4) * 2400 - 23600,
    width: 2000,
    height: 2400,
    z: id,
    org: { kind: "frame", rank: id },
    card: { title: "Sheet " + id, text: "", revision: 1 },
  }));
  ipc.invoke = async (cmd, args) => {
    if (cmd === "overview") return frames;
    if (cmd === "exchange_bytes") {
      stats.bytes += args.byteLength;
      stats.maxChunk = Math.max(stats.maxChunk, args.byteLength);
      stats.chunks++;
      return;
    }
    if (cmd === "exchange") {
      const req = JSON.parse(args.request);
      if (req.op === "output") {
        stats.bytes = stats.maxChunk = stats.chunks = stats.queries = 0;
        stats.start = performance.now();
        stats.format = req.format;
        stats.expected = req.width * req.height * 4;
        return "a".repeat(32);
      }
      stats.elapsed = performance.now() - stats.start;
      if (req.op === "cancel") stats.cancelled++;
      if (req.op === "finish") stats.finished++;
      return;
    }
    if (cmd === "graph") return [];
    if (cmd === "index_next") return;
    const out = await invoke(cmd, args);
    if (cmd === "storage" && JSON.parse(args.request).op === "viewport") {
      stats.queries++;
      for (const p of out) {
        const k = Number(p.id);
        if (k % 4 === 0) continue;
        p.vector = {
          kind: ["", "ellipse", "sticky", "diamond"][k % 4],
          width: 2,
          opacity: 90,
          dash: 0,
          angle: k % 90,
          fill: k % 4 === 2 ? "#ffea97" : "#d4ede6",
          color: "#198673",
        };
      }
    }
    return out;
  };
}
function sample() {
  const samples = [];
  let prev = performance.now(),
    peak = 0;
  function onFrame(now) {
    if (!window.tracking) return;
    peak = Math.max(peak, performance.memory.usedJSHeapSize);
    samples.push(now - prev);
    prev = now;
    requestAnimationFrame(onFrame);
  }
  window.tracking = true;
  requestAnimationFrame(onFrame);
  window.stopTracking = () => {
    window.tracking = false;
    samples.sort((a, b) => a - b);
    return {
      ...window.exportStats,
      peakHeap: peak,
      frameMs: [0.5, 0.95].map((v) => samples[Math.floor(v * samples.length)]),
    };
  };
}
const server = await preview({
  preview: { host: "127.0.0.1", port: 4198, strictPort: true },
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--enable-precise-memory-info"],
});
const url = "http://127.0.0.1:4198";
const p = await browser.newPage({ viewport: { width: 1420, height: 880 } });
const button = (name) => p.getByRole("button", { name, exact: true });
const area = p.getByRole("combobox", { name: "Area" });
const report = (data) => process.stdout.write(JSON.stringify(data) + "\n");
async function measure() {
  await p.addInitScript(canvasFixture, {
    count: 10000,
    pitch: 80,
    editing: true,
    offset: -20000,
  });
  await p.addInitScript(stress);
  await p.goto(url);
  await button("Pen").waitFor();
  const cdp = await p.context().newCDPSession(p);
  async function heap() {
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Runtime.getHeapUsage")).usedSize;
  }
  const before = await heap(),
    start = Date.now();
  await button("Import and export").click();
  await expect(button("Export PNG")).toBeEnabled({ timeout: 30000 });
  report({ previewMs: Date.now() - start, before });
  await button("Export PNG").click();
  await button("Cancel export").click();
  await expect(p.locator(".be-footer")).toContainText("cancelled");
  await p.evaluate(sample);
  await button("Export PNG").click();
  await expect(p.locator(".be-footer")).toContainText("complete", {
    timeout: 90000,
  });
  const png = await p.evaluate(() => window.stopTracking());
  expect(png.bytes).toBe(png.expected);
  expect(png.maxChunk).toBeLessThanOrEqual(256 * 1024);
  expect(png.cancelled).toBe(1);
  report(png);
  await area.selectOption("presentation");
  await expect(button("Export PDF")).toBeEnabled({ timeout: 30000 });
  await p.evaluate(sample);
  await button("Export PDF").click();
  await expect(p.locator(".be-footer")).toContainText("complete", {
    timeout: 90000,
  });
  const pdf = await p.evaluate(() => window.stopTracking());
  expect(pdf.bytes).toBeGreaterThan(0);
  expect(pdf.finished).toBe(2);
  report(pdf);
  await button("Close import and export").click();
  await expect.poll(() => p.workers().length).toBe(0);
  report({ afterClose: await heap(), liveWorkers: p.workers().length });
}
async function examples() {
  await mkdir("docs/examples", { recursive: true });
  await p.goto(url);
  await p.getByRole("textbox").fill("Field journal");
  await button("Create workspace").click();
  await button("New board").click();
  const input = p.getByRole("dialog").getByRole("textbox");
  await input.fill("Estuary survey");
  await input.press("Enter");
  await button("Frames and layouts").waitFor();
  const s = p.locator(".surface");
  const notes = [
    [
      245,
      205,
      "Mouth of the bay",
      "08:15   •   High water\nPhotograph the high-water mark.\nLog tide height and wind.",
    ],
    [
      850,
      205,
      "Sandbar transect",
      "14:30   •   Low water\nRecord exposed channels.\nSurvey the eastern bank.",
    ],
  ];
  for (const [x, y, title, text] of notes) {
    await s.dblclick({ position: { x, y } });
    await p.getByLabel("Title", { exact: true }).fill(title);
    await p.getByLabel("Card text").fill(text);
    await button("Add card").click();
    await expect(p.getByRole("dialog")).toHaveCount(0);
  }
  await button("Connect card").dragTo(s, {
    targetPosition: { x: 245, y: 205 },
  });
  await expect(p.locator("[data-wires]")).toHaveAttribute("data-wires", "1");
  await p.locator(".wire-menu").click();
  await p.getByLabel("Visible connections").selectOption({ index: 1 });
  await p.getByLabel("Label", { exact: true }).fill("Compare at dusk");
  await p.getByRole("combobox", { name: "Path" }).selectOption("1");
  await p.getByLabel("Bidirectional").check();
  await button("Save changes").click();
  await expect(p.getByRole("dialog")).toHaveCount(0);
  for (const [x, y, title] of notes) {
    await s.click({ position: { x, y } });
    await button("Frames and layouts").click();
    await p
      .getByLabel("Container name")
      .fill(
        title === "Mouth of the bay"
          ? "01    Morning survey"
          : "02    Afternoon survey",
      );
    await button("Wrap selection").click();
    await expect(p.getByRole("dialog")).toHaveCount(0);
  }
  await button("Sticky note").click();
  await s.click({ position: { x: 555, y: 414 } });
  await s.dblclick({ position: { x: 555, y: 414 } });
  await p.getByLabel("Card text").fill("Bring samples back before sunset");
  await button("Save").click();
  await expect(p.getByRole("dialog")).toHaveCount(0);
  await button("Import and export").click();
  await p.getByLabel("Dot grid").check();
  await p.getByLabel("Scale").selectOption("2");
  await expect(button("Export PNG")).toBeEnabled();
  await p.screenshot({ path: "docs/screenshots/board-export.png" });
  for (const ext of ["png", "jpg", "pdf", "frames.pdf"]) {
    if (ext === "frames.pdf") await area.selectOption("presentation");
    else
      await p
        .getByRole("combobox", { name: "Format" })
        .selectOption(ext === "jpg" ? "jpeg" : ext);
    const label = ext === "jpg" ? "JPEG" : ext === "png" ? "PNG" : "PDF";
    const [file] = await Promise.all([
      p.waitForEvent("download"),
      button("Export " + label).click(),
    ]);
    await file.saveAs("docs/examples/estuary." + ext);
    await expect(p.locator(".be-footer")).toContainText("complete");
  }
}
try {
  if (process.argv.includes("--examples")) await examples();
  else await measure();
} finally {
  await browser.close();
  await server.close();
}
