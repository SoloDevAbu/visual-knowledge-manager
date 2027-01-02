/* global console, window,performance,requestAnimationFrame,document */
import { preview } from "vite";
import process from "node:process";
import { chromium, expect } from "@playwright/test";
import { filesFixture } from "../tests/filesFixture.ts";
function fixture(dense) {
  const ipc = window.__TAURI_INTERNALS__,
    old = ipc.invoke;
  const id = (i) => String(i).padStart(32, "0");
  const titles = [
    "North inlet",
    "Moon phases",
    "Tidal rhythms",
    "Spring tides",
    "Coastal atlas",
    "Weather log",
    "Tide tables",
    "Survey notes",
    "Water levels",
  ];
  const nodes = Array.from({ length: dense ? 400 : 9 }, (_, i) => ({
    id: id(i + 1),
    title: titles[i] ?? "Sample " + i,
    kind: ["note", "text", "note", "note", "bookmark", "file"][i % 6],
  }));
  const pairs = dense
    ? Array.from({ length: 300 }, (_, i) => [i % 100, i + 100])
    : [
        [2, 0],
        [1, 2],
        [2, 3],
        [3, 0],
        [2, 4],
        [2, 5],
        [2, 6],
        [2, 7],
        [2, 8],
        [6, 3],
      ];
  const edges = pairs.map(([a, b], i) => ({
    source: nodes[a].id,
    target: nodes[b].id,
    id: id(i + 900),
    kind: i > 3 && i % 2 ? "mention" : "link",
    visual: 1,
    both: +(i === 3),
  }));
  const cards = nodes
    .slice(0, dense ? 60 : 4)
    .map(({ id: item, title }, i) => ({
      id: id(i + 500),
      item,
      title,
      revision: 1,
      z: i,
      style: i === 1 ? 1 : 2,
      color: [1, 2, 4, 3][i % 4],
      x: dense ? (i % 10) * 86 - 426 : [-420, -420, 84, 184][i],
      y: dense ? Math.floor(i / 10) * 78 - 212 : [-190, 50, -184, 53][i],
      width: dense ? 57 : 235,
      height: dense ? 51 : 130,
      card: {
        title,
        text:
          [
            "Recording station 03\nRocky coast · Eastern shore",
            "New and full moons produce the strongest tides.",
            "Compare water levels across two lunar cycles.",
            "Look for the largest tidal range near the equinox.",
          ][i] ?? "",
        revision: 1,
      },
    }));
  const wires = (
    dense
      ? Array.from({ length: 1000 }, (_, i) => [
          i % 60,
          ((i % 60) + 1 + Math.floor(i / 60)) % 60,
        ])
      : pairs.slice(0, 4)
  ).map(([a, b], i) => ({
    id: id(i + 800),
    seq: i + 1,
    a: cards[a],
    b: cards[b],
    style: {
      label: dense
        ? ""
        : ["Observed at", "Influences", "Predicts", "Compare"][i],
      route: dense ? 0 : [0, 1, 2, 1][i],
      width: dense ? 1 : 2,
      color: i % 5,
      dash: i === 3 ? 1 : 0,
      both: i === 3,
    },
  }));
  ipc.invoke = async (cmd, args) => {
    const r = JSON.parse(args?.request ?? "{}");
    if (cmd === "storage" && ["viewport", "stack"].includes(r.op)) return cards;
    if (cmd !== "graph") return old(cmd, args);
    if (r.op === "nodes") return nodes.slice(0, 100);
    if (r.op === "wires") return wires.slice(r.after, r.after + 100);
    if (r.op === "locations")
      return cards
        .filter((c) => c.item === r.item)
        .map((shape) => ({
          shape,
          name: "Field journal",
          board: "2".repeat(32),
        }));
    const list = edges.filter((e) =>
      r.items.includes(r.incoming ? e.target : e.source),
    );
    return {
      count: list.length,
      edges: list.slice(r.offset, r.offset + 100).map((e) => ({
        ...e,
        node: nodes[Number(r.incoming ? e.source : e.target) - 1],
      })),
    };
  };
}
const server = await preview({
  preview: { host: "127.0.0.1", port: 4182, strictPort: true },
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
const shots = process.argv.includes("--screenshots");
try {
  const page = await browser.newPage({
    viewport: { width: 1310, height: 850 },
  });
  await page.addInitScript({
    content: `(${filesFixture})(2);(${fixture})(${!shots})`,
  });
  await page.goto("http://127.0.0.1:4182/");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const surface = page.locator(".surface");
  await page
    .locator(shots ? '[data-wires="4"]' : '[data-wires="1000"]')
    .waitFor();
  await expect(surface).not.toHaveAttribute("data-visible", "0");
  const cdp = await page.context().newCDPSession(page);
  async function heap() {
    await cdp.send("HeapProfiler.collectGarbage");
    return (await cdp.send("Runtime.getHeapUsage")).usedSize;
  }
  const frames = [],
    layout = [],
    selection = [];
  const box = await surface.boundingBox();
  if (shots) {
    await page.screenshot({ path: "docs/screenshots/connections.png" });
    await button("Use dark theme").click();
  } else {
    const x = box.x + box.width / 2 - 401,
      y = box.y + box.height / 2 - 185;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await expect(surface).toHaveAttribute("data-selected", "1");
    let t = performance.now();
    for (let i = 0; i < 60; i++) {
      await page.mouse.move(x + Math.sin(i / 10) * 70, y + i);
      await page.evaluate(() => new Promise(requestAnimationFrame));
      const now = performance.now();
      frames.push(now - t);
      t = now;
    }
    await page.mouse.up();
  }
  let before, initial;
  async function settled() {
    // Separate immediate close retention from pending browser events and React cleanup.
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    return { heap: await heap(), ...(await cdp.send("Memory.getDOMCounters")) };
  }
  for (let i = 0; i < (shots ? 1 : 21); i++) {
    await button("Knowledge graph").click();
    await expect(page.locator(".graph-foot span")).toContainText(
      shots ? "9 items" : "400 items",
    );
    const canvas = page.locator(".graph-body canvas");
    await expect(canvas).toHaveAttribute("data-layout", /^\d/);
    layout.push(Number(await canvas.getAttribute("data-layout")));
    selection.push(
      await page.evaluate(async () => {
        const select = document.querySelector('[aria-label="Graph item"]');
        const start = performance.now();
        select.selectedIndex = 3;
        select.dispatchEvent(new window.Event("change", { bubbles: true }));
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        return performance.now() - start;
      }),
    );
    await expect(page.locator(".graph-panel h2")).toHaveText("Tidal rhythms");
    if (shots) await page.screenshot({ path: "docs/screenshots/graph.png" });
    await button("Close graph").click();
    await expect.poll(() => page.workers().length).toBe(0);
    await expect(page.locator(".network-dialog")).toHaveCount(0);
    if (!i) {
      before = await heap();
      initial = await settled();
    }
  }
  const stats = (a) =>
    [0.5, 0.95].map((q) => a.sort((a, b) => a - b)[Math.floor(q * a.length)]);
  const retainedHeapBytes = (await heap()) - before;
  const final = await settled();
  console.log({
    dragFrameMs: stats(frames),
    layoutMs: stats(layout),
    selectTwoFramesMs: stats(selection),
    retainedHeapBytes,
    initial,
    final,
  });
  if (!shots) {
    // Isolate style reads from the uninstrumented timing and heap runs.
    await button("Knowledge graph").click();
    const canvas = page.locator(".graph-body canvas");
    await expect(canvas).toHaveAttribute("data-layout", /^\d/);
    const reads = await canvas.evaluate(async (el) => {
      const proto = window.CSSStyleDeclaration.prototype;
      const get = proto.getPropertyValue;
      let count = 0;
      proto.getPropertyValue = function (key) {
        if (["--base", "--ink", "--accent"].includes(key)) count++;
        return get.call(this, key);
      };
      try {
        for (let i = 0; i < 16; i++) {
          el.dispatchEvent(new window.KeyboardEvent("keydown", { key: "+" }));
          await new Promise(requestAnimationFrame);
        }
        return count;
      } finally {
        proto.getPropertyValue = get;
      }
    });
    console.log({ zoomStyleReads: reads });
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThanOrEqual(16 * 3);
    await button("Close graph").click();
    await expect.poll(() => page.workers().length).toBe(0);
  }
} finally {
  await browser.close();
  await server.close();
}
