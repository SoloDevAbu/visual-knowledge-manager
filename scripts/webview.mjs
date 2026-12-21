import { URL } from "node:url";
import { chromium, expect } from "@playwright/test";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9321");
try {
  const page = browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((p) => new URL(p.url()).hostname === "tauri.localhost");
  if (!page) throw Error("No Tauri page");
  await expect(page.getByRole("status")).toHaveText(
    /^Local · v\d+\.\d+\.\d+$/,
    { timeout: 15000 },
  );
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("checkbox").check();
  await expect(
    page.getByRole("button", { name: "Use light theme" }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(/^Local · v\d+\.\d+\.\d+$/);
} finally {
  await browser.close();
}
