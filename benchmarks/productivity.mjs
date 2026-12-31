/* global document,window,console,performance,KeyboardEvent,requestAnimationFrame */
import process from "node:process";
import { chromium } from "@playwright/test";
import { preview } from "vite";
import { canvasFixture } from "../tests/canvasFixture.ts";

// Production UI with simulated IPC. Keep the 100k library virtual and return
// only the requested page, including during command palette filtering.
const server = await preview({
  preview: { host: "127.0.0.1", port: 4193, strictPort: true },
});
try {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  try {
    const page = await browser.newPage();
    await page.addInitScript(canvasFixture, { count: 100000, pitch: 185 });
    await page.addInitScript(() => {
      const ipc = window.__TAURI_INTERNALS__,
        invoke = ipc.invoke;
      const board = (i) => ({
        workspace: "one",
        kind: "board",
        title: "Survey " + i,
        id: i ? "b" + i : "two",
        icon: 0,
        color: 2,
        revision: 1,
      });
      ipc.invoke = async (cmd, args) => {
        if (cmd === "productivity")
          return args.update
            ? null
            : {
                tabs: Array.from({ length: 24 }, (_, i) => board(i)),
                keys: {},
                recent: [],
                pinned: [],
              };
        if (cmd === "inbox") return 22;
        if (cmd === "index_next") return { failed: false };
        if (cmd === "storage") {
          const r = JSON.parse(args.request);
          if (r.op === "trail" && r.kind === "board") {
            const [workspace] = await invoke(cmd, args);
            return [
              workspace,
              board(r.id === "two" ? 0 : Number(r.id.slice(1))),
            ];
          }
          if (r.op === "browse" && ["recent", "all"].includes(r.query.scope)) {
            if (r.query.limit > 8) throw Error("Unbounded palette query");
            return Array.from({ length: r.query.limit }, (_, i) =>
              board(99990 + i),
            );
          }
        }
        return invoke(cmd, args);
      };
    });
    await page.goto("http://127.0.0.1:4193");
    await page.waitForSelector(".surface[data-frame]");
    await page.waitForSelector(".pd-tabs > div:nth-child(24)");
    const restoreMs = await page.evaluate(() => performance.now());
    const cdp = await page.context().newCDPSession(page);
    async function memory() {
      await cdp.send("HeapProfiler.collectGarbage");
      const { usedSize } = await cdp.send("Runtime.getHeapUsage");
      const { nodes, jsEventListeners } = await cdp.send(
        "Memory.getDOMCounters",
      );
      return {
        usedSize,
        nodes,
        jsEventListeners,
        workers: page.workers().length,
      };
    }
    const cycles = (count) =>
      page.evaluate(async (n) => {
        const samples = { switch: [], palette: [], dispatch: [] };
        const frame = () =>
          new Promise((resolve) => requestAnimationFrame(resolve));
        async function time(name, ready, start) {
          for (let i = 0; i < 120; i++) {
            await frame();
            if (ready()) {
              samples[name].push(performance.now() - start);
              return;
            }
          }
          throw Error("Timed out " + name);
        }
        for (let i = 1; i <= n; i++) {
          const target = i % 24;
          let start = performance.now();
          window.dispatchEvent(
            new KeyboardEvent("keydown", { key: "PageDown", ctrlKey: true }),
          );
          samples.dispatch.push(performance.now() - start);
          await time(
            "switch",
            () =>
              document.querySelector("h1")?.textContent ===
                "Survey " + target &&
              document.querySelector(".surface[data-frame]"),
            start,
          );
          if (document.querySelectorAll(".board-area").length !== 1)
            throw Error("Multiple active boards");
          if (i % 2) continue;
          start = performance.now();
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "P",
              ctrlKey: true,
              shiftKey: true,
            }),
          );
          await time(
            "palette",
            () => document.querySelector(".pd-modal[open] [role=option]"),
            start,
          );
          document.querySelector('[aria-label="Dismiss palette"]').click();
          await frame();
        }
        return Object.fromEntries(
          Object.entries(samples).map(([name, values]) => {
            const first = values[0];
            values.sort((a, b) => a - b);
            return [
              name,
              {
                first,
                p50: values[Math.floor(values.length * 0.5)],
                p95: values[Math.floor(values.length * 0.95)],
              },
            ];
          }),
        );
      }, count);
    const warmup = await cycles(24);
    const before = await memory();
    const ms = await cycles(96);
    const after = await memory();
    console.log(JSON.stringify({ restoreMs, warmup, ms, before, after }));
    if (after.workers || after.usedSize - before.usedSize > 8 * 1024 * 1024)
      throw Error("Inactive board resource regression");
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
