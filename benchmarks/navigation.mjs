/* global document,performance,requestAnimationFrame */
import { preview } from "vite";
import process from "node:process";
import { chromium } from "@playwright/test";

// Measure production React rendering independently of SQLite and IPC.
// Generate just the requested page of a virtual 10k-board library.
const server = await preview({
  preview: { host: "127.0.0.1", port: 4175, strictPort: true },
});
try {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      globalThis.isTauri = true;
      function make(workspace, kind, i) {
        const id = kind === "workspace" ? workspace : kind + i;
        return {
          id,
          workspace,
          kind,
          title: kind + " " + id,
          created: 1,
          modified: 2,
          position: i,
          revision: 1,
          parent: null,
          color: i % 6,
          icon: 0,
        };
      }
      globalThis.__TAURI_INTERNALS__ = {
        async invoke(cmd, args) {
          if (cmd === "initialize")
            return {
              version: "benchmark",
              preferences: {
                workspace: "0",
                theme: "light",
                revision: 0,
                board: null,
              },
            };
          const r = JSON.parse(args.request);
          if (r.op === "camera")
            return { x: 0, y: 0, zoom: 1, grid: true, revision: 0 };
          if (r.op === "viewport") return [];
          if (r.op === "save")
            return { ...r.preferences, revision: r.preferences.revision + 1 };
          if (r.op === "trail")
            return [
              make(r.workspace, "workspace", 0),
              ...(r.kind === "board" ? [make(r.workspace, "board", 0)] : []),
            ];
          if (r.op !== "browse") throw Error(r.op);
          const q = r.query;
          const kind = {
            children: "board",
            branches: "project",
            collections: "collection",
            workspaces: "workspace",
          }[q.scope];
          const count = {
            board: 10000,
            project: 1000,
            collection: 4,
            workspace: 100,
          }[kind];
          const start = q.after ? Number(q.after.replace(kind, "")) + 1 : 0;
          return Array.from(
            { length: Math.min(count - start, q.limit) },
            (_, i) => make(q.workspace ?? String(start + i), kind, start + i),
          );
        },
      };
    });
    await page.goto("http://127.0.0.1:4175");
    await page.waitForSelector(".tile");
    const cdp = await page.context().newCDPSession(page);
    async function heap() {
      await cdp.send("HeapProfiler.collectGarbage");
      return (await cdp.send("Runtime.getHeapUsage")).usedSize;
    }
    async function cycles(count) {
      return page.evaluate(async (count) => {
        const samples = { switch: [], open: [], close: [] };
        async function time(op, start, selector) {
          for (let i = 0; i < 60; i++) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            if (
              document.querySelector(selector) &&
              (op !== "switch" || !document.querySelector("dialog"))
            ) {
              await new Promise((resolve) => requestAnimationFrame(resolve));
              samples[op].push(performance.now() - start);
              return;
            }
          }
          throw Error("Did not render " + selector);
        }
        for (let i = 0; i < count; i++) {
          document.querySelector(".switch").click();
          for (
            let wait = 0;
            wait < 60 && !document.querySelector(".picker .symbol");
            wait++
          )
            await new Promise((resolve) => requestAnimationFrame(resolve));
          let start = performance.now();
          document.querySelectorAll(".picker button")[1 - (i % 2)].click();
          await time("switch", start, ".tile");
          if (!document.querySelector(".tile"))
            await new Promise((resolve) => requestAnimationFrame(resolve));
          if (
            document.querySelectorAll(".tile").length !== 18 ||
            document.querySelector(".switch").textContent !==
              "workspace " + (1 - (i % 2))
          )
            throw Error("Wrong workspace or unbounded results");
          start = performance.now();
          document.querySelector(".tile .open").click();
          await time("open", start, ".surface[data-frame]");
          start = performance.now();
          document.querySelector("nav button").click();
          await time("close", start, ".tile");
        }
        return samples;
      }, count);
    }
    await cycles(6);
    const before = await heap();
    const results = await cycles(50);
    const after = await heap();
    process.stdout.write(
      JSON.stringify({
        before,
        after,
        chromium: browser.version(),
        ...Object.fromEntries(
          Object.entries(results).map(([key, x]) => {
            x.sort((a, b) => a - b);
            return [key + "MedianP95Ms", [x[24], x[47]]];
          }),
        ),
      }) + "\n",
    );
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
