/* global performance, document, requestAnimationFrame */
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import process from "node:process";
import { preview } from "vite";
import { chromium } from "@playwright/test";

const files = readdirSync("dist", { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile())
  .map((f) => readFileSync(f.parentPath + "/" + f.name));
const bytes = files.reduce((sum, f) => sum + f.length, 0);
const gzip = files.reduce((sum, f) => sum + gzipSync(f).length, 0);
if (gzip > 100 * 1024)
  throw Error("Shell exceeds 100 KiB gzip budget: " + gzip);

const server = await preview({
  preview: { host: "127.0.0.1", port: 4174, strictPort: true },
});
try {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  try {
    const page = await browser.newPage();
    await page.goto("http://127.0.0.1:4174");
    await page
      .getByRole("status")
      .filter({ hasText: "Browser preview" })
      .waitFor();
    const timing = await page.evaluate(async () => {
      const samples = [];
      const start = performance.now();
      for (let i = 0; i < 20; i++) {
        const before = performance.now();
        document.querySelector("header button").click();
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
        if (
          document.querySelector(".shell").dataset.theme !==
          (i % 2 ? "light" : "dark")
        )
          throw Error("Theme did not change");
        samples.push(performance.now() - before);
      }
      samples.sort((a, b) => a - b);
      return {
        navigationToStatusObservedMs: start,
        toggleTwoFramesMedianMs: (samples[9] + samples[10]) / 2,
      };
    });
    process.stdout.write(
      JSON.stringify({ bytes, gzip, chromium: browser.version(), ...timing }) +
        "\n",
    );
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
