import { canvasFixture } from "../tests/canvasFixture.ts";
import { createServer } from "vite";
import { chromium, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import process from "node:process";
const server = await createServer({
  server: { host: "127.0.0.1", port: 5198, strictPort: true },
});
const rust = spawn(
  "cargo",
  [
    "test",
    "--locked",
    "--test",
    "search",
    "panel_fixture",
    "--",
    "--ignored",
    "--nocapture",
  ],
  { cwd: "src-tauri", stdio: ["pipe", "pipe", "inherit"] },
);
let browser;
try {
  await server.listen();
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  const p = await browser.newPage({ viewport: { width: 1024, height: 820 } });
  p.on("pageerror", (e) => process.stderr.write(String(e)));
  const replies = [];
  createInterface({ input: rust.stdout }).on("line", (line) => {
    if (line.startsWith("REPLY ")) replies.shift()(JSON.parse(line.slice(6)));
  });
  await p.exposeFunction(
    "requestFixture",
    (data) =>
      new Promise((resolve, reject) => {
        replies.push((result) =>
          "Ok" in result ? resolve(result.Ok) : reject(Error("request failed")),
        );
        rust.stdin.write(JSON.stringify(data) + "\n");
      }),
  );
  await p.route("**/src/main.tsx", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: 'import "/tests/searchPanel.tsx"',
    }),
  );
  await p.goto(server.resolvedUrls.local[0]);
  await p.waitForSelector("body[data-pdf=ok]");
  await p.evaluate(() => {
    const editor = globalThis.document.createElement("div");
    editor.contentEditable = "true";
    editor.textContent = "Unsaved changes";
    globalThis.document.body.append(editor);
    editor.focus();
  });
  await p.keyboard.press("Control+k");
  await expect(p.getByRole("dialog")).toHaveCount(0);
  await p.locator("[contenteditable]").evaluate((el) => el.remove());
  await p.keyboard.press("Control+k");
  const input = p.getByLabel("Search library");
  await input.fill("tidal");
  await expect(p.locator("article")).toHaveCount(6, { timeout: 30000 });
  const button = (name) => p.getByRole("button", { name, exact: true });
  await p.screenshot({ path: "docs/screenshots/search.png" });
  await button("Filters").click();
  await button("Condition").click();
  await expect(p.locator("article")).toHaveCount(4);
  await button("Saved").click();
  await p.getByPlaceholder("Name this search").fill("Tidal notes");
  await p.getByLabel("Save as").selectOption("yes");
  await button("Save").click();
  await expect(button("Tidal notes")).toBeVisible();
  await button("Duplicate Tidal notes").click();
  await expect(button("Tidal notes copy")).toBeVisible();
  await button("Edit Tidal notes copy").click();
  await button("Filters").click();
  await p.getByLabel("Value", { exact: true }).selectOption("bookmark");
  await expect(p.locator("article")).toHaveCount(1);
  await button("Saved").click();
  await p.getByPlaceholder("Name this search").fill("Survey sites");
  await button("Update").click();
  await expect(button("Survey sites")).toBeVisible();
  await button("Tidal notes").click();
  await expect(p.locator("article")).toHaveCount(4);
  await button("Remove Survey sites").click();
  await expect(button("Survey sites")).toHaveCount(0);
  await button("Tags & fields").click();
  await p
    .getByRole("checkbox", { name: /^Select/ })
    .nth(1)
    .check();
  await button("Apply").click();
  await expect(button("Fieldwork · 2")).toBeVisible();
  await p.getByPlaceholder("Field name").fill("Station");
  await p.getByLabel("Field type").selectOption("number");
  await p.getByPlaceholder("Field value").fill("14");
  await button("Set field").click();
  await expect(button("Station · 14")).toBeVisible();
  await p.screenshot({ path: "docs/screenshots/search-fields.png" });
  await input.focus();
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(p.locator("body")).toHaveAttribute(
    "data-placement",
    /^[a-f0-9]{32}$/,
  );
  await p.keyboard.press("Control+k");
  await button("Clear history").click();
  await expect(button("Clear history")).toHaveCount(0);
  const board = await browser.newPage();
  await board.addInitScript(canvasFixture, {
    count: 1000,
    pitch: 60,
    software: true,
  });
  await board.goto(server.resolvedUrls.local[0]);
  await board.waitForSelector(".drawing canvas");
  const stats = await board.evaluate(async () => {
    const { previews } = await import("/tests/previewFixture.ts");
    const { extract } = await import("/src/search/indexing.ts");
    previews({ pages: 200 });
    const native = globalThis.__TAURI_INTERNALS__;
    const { asset, token } = await native.invoke("preview_begin", {
      id: "3".repeat(32),
    });
    const buffer = await native.invoke("preview_read", {
      token,
      offset: 0,
      length: asset.bytes,
    });
    const surface = globalThis.document.querySelector(".surface");
    const start = surface.style.backgroundPosition;
    const intervals = [];
    let running = true;
    const begin = globalThis.performance.now();
    let last = begin;
    function pan() {
      if (!running) return;
      const now = globalThis.performance.now();
      intervals.push(now - last);
      last = now;
      surface.dispatchEvent(
        new globalThis.WheelEvent("wheel", {
          deltaX: 6,
          deltaY: 7,
          bubbles: true,
          cancelable: true,
        }),
      );
      globalThis.requestAnimationFrame(pan);
    }
    globalThis.requestAnimationFrame(pan);
    const body = await extract(
      asset,
      new Uint8Array(buffer),
      new globalThis.AbortController().signal,
    );
    running = false;
    intervals.sort((a, b) => a - b);
    return {
      elapsed: globalThis.performance.now() - begin,
      frames: intervals.length,
      p95: intervals[Math.floor(intervals.length * 0.95)],
      moved: start !== surface.style.backgroundPosition,
      extracted: body.includes("Lighthouse"),
    };
  });
  expect(stats.moved && stats.extracted).toBeTruthy();
  process.stdout.write(JSON.stringify(stats) + "\n");
  process.stdout.write("Search panel and PDF passed\n");
} finally {
  rust.stdin.end();
  await browser?.close();
  await server.close();
}
