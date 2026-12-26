/* global document, KeyboardEvent, performance */
import process from "node:process";
import { createServer, preview } from "vite";
import { chromium } from "@playwright/test";

function stats(samples) {
  samples.sort((a, b) => a - b);
  return [0.5, 0.95].map((q) =>
    Number(samples[Math.ceil(samples.length * q) - 1].toFixed(3)),
  );
}
const lengths = [1024, 16384, 120 * 1024];
const content = (n) =>
  "Study the shoreline at low tide. ".repeat(Math.ceil(n / 33)).slice(0, n);
const modules = await createServer({
  configFile: false,
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
try {
  const { serialize, readDoc } = await modules.ssrLoadModule(
    "/src/editor/model.ts",
  );
  for (const length of lengths) {
    const doc = readDoc({ text: content(length) }),
      samples = [];
    for (let i = 0; i < 105; i++) {
      const start = performance.now();
      serialize(doc, "Study", 1);
      if (i >= 5) samples.push(performance.now() - start);
    }
    process.stdout.write(
      JSON.stringify({ length, nodeSerializeMs: stats(samples) }) + "\n",
    );
  }
  const { parseMarkdown } = await modules.ssrLoadModule(
    "/src/editor/markdown.ts",
  );
  const row = "| sample ".repeat(10) + "|";
  const md = [
    row,
    "| --- ".repeat(10) + "|",
    ...Array(39).fill(row),
    "",
    "```python",
    "print(42)\n".repeat(2500),
    "```",
  ].join("\n");
  const parse = [],
    save = [];
  for (let i = 0; i < 33; i++) {
    const start = performance.now(),
      doc = parseMarkdown(md),
      middle = performance.now();
    const card = serialize(doc, "Technical", 0);
    if (i >= 3) {
      parse.push(middle - start);
      save.push(performance.now() - middle);
    }
    if (!card.text.includes("sample") || doc.firstChild.childCount !== 40)
      throw Error("Missing cells");
  }
  process.stdout.write(
    JSON.stringify({
      cells: 400,
      codeChars: 25000,
      parseMs: stats(parse),
      serializeMs: stats(save),
    }) + "\n",
  );
} finally {
  await modules.close();
}

const server = await preview({
  preview: { host: "127.0.0.1", port: 4183, strictPort: true },
});
try {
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
      const { usedSize } = await cdp.send("Runtime.getHeapUsage");
      return usedSize;
    }
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.goto("http://127.0.0.1:4183");
    await page.getByRole("textbox").fill("Studio");
    await button("Create workspace").click();
    await button("New board").click();
    const field = page.getByRole("dialog").getByRole("textbox");
    await field.fill("Study");
    await field.press("Enter");
    const surface = page.locator(".surface"),
      body = page.getByLabel("Card text");
    await button("Note card").waitFor();
    const points = [
      { x: 170, y: 230 },
      { x: 440, y: 230 },
      { x: 710, y: 230 },
    ];
    for (const [i, length] of lengths.entries()) {
      const start = performance.now();
      await surface.dblclick({ position: points[i] });
      await body.waitFor();
      const openMs = performance.now() - start;
      await body.fill(content(length));
      await body.press("Control+End");
      const { typing, formatting } = await body.evaluate(async (el) => {
        const typing = [],
          formatting = [];
        // Include the mutation observer turn. No frame or presentation fence.
        for (let i = 0; i < 80; i++) {
          const t = performance.now();
          if (!document.execCommand("insertText", false, "a"))
            throw Error("Typing failed");
          await Promise.resolve();
          typing.push(performance.now() - t);
          if (i % 4 === 0) {
            const f = performance.now();
            el.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "b",
                ctrlKey: true,
                bubbles: true,
                cancelable: true,
              }),
            );
            await Promise.resolve();
            formatting.push(performance.now() - f);
          }
        }
        if (!el.querySelector("strong")) throw Error("Formatting failed");
        return { typing, formatting };
      });
      const end = performance.now();
      await page
        .locator(".note-footer")
        .getByText("Saved", { exact: true })
        .waitFor();
      const savedMs = performance.now() - end;
      const previewCommitMs = Number(await surface.getAttribute("data-commit"));
      await body.press("Control+Enter");
      await body.waitFor({ state: "detached" });
      process.stdout.write(
        JSON.stringify({
          chromium: browser.version(),
          length,
          openMs,
          typing: stats(typing),
          formatting: stats(formatting),
          savedMs,
          previewCommitMs,
        }) + "\n",
      );
    }
    const memory = [await heap()],
      open = [],
      close = [];
    for (let i = 0; i < 36; i++) {
      const index = i % 3;
      const start = performance.now();
      await surface.dblclick({ position: points[index] });
      await body.waitFor();
      open.push(performance.now() - start);
      if (
        (await body.evaluate((el) => el.textContent.length)) !==
        lengths[index] + 80
      )
        throw Error("Wrong document");
      const t = performance.now();
      await body.press("Control+Enter");
      await body.waitFor({ state: "detached" });
      close.push(performance.now() - t);
      if (await page.locator(".ProseMirror").count())
        throw Error("Leaked editor");
      if ((i + 1) % 12 === 0) memory.push(await heap());
    }
    process.stdout.write(
      JSON.stringify({
        openMs: stats(open),
        closeMs: stats(close),
        postGcBytes: memory,
      }) + "\n",
    );
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
