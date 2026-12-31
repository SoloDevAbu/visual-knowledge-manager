import console from "node:console";
import process from "node:process";
import { probe, windowsPlayback } from "./codecs.mjs";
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
  console.log("WebView2 codec hints", await page.evaluate(probe));
  await expect(
    page.getByRole("heading", { name: "Your workspace" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("checkbox", { name: "Dark theme", exact: true }).check();
  await expect(
    page.getByRole("button", { name: "Use light theme" }),
  ).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(/^Local · v\d+\.\d+\.\d+$/);
  await page.getByRole("button", { name: "Back to overview" }).click();
  await page.getByRole("textbox").fill("Studio");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("button", { name: "New board" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Blueprint");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create board" })
    .click();
  await expect(page.getByRole("heading", { name: "Blueprint" })).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(/^Local · v\d+\.\d+\.\d+$/);
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.locator(".surface")).toHaveAttribute("data-saved", "1");
  await page.getByRole("button", { name: "Note card" }).click();
  await page.getByLabel("Title", { exact: true }).fill("Persistent note");
  await page.getByLabel("Card text").fill("Stored locally");
  await page.getByLabel("Card text").press("Control+a");
  await page.getByLabel("Card text").press("Control+b");
  await page.getByRole("button", { name: "Add card" }).click();
  const surface = page.locator(".surface");
  await expect(surface).toHaveAttribute("data-edits", "1");
  await surface.press("ArrowRight");
  await expect(surface).toHaveAttribute("data-edits", "2");
  await surface.press("Control+z");
  await expect(surface).toHaveAttribute("data-edits", "3");
  await page.reload();
  await expect(page.locator(".percentage")).toHaveText("125%");
  await expect(page.getByRole("heading", { name: "Blueprint" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Use light theme" }),
  ).toBeVisible();
  await expect(surface).toHaveAttribute("data-visible", "1");
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  await surface.press("Control+a");
  await page.getByRole("button", { name: "Edit card" }).click();
  await expect(page.getByLabel("Card text").locator("strong")).toHaveText(
    "Stored locally",
  );
  await windowsPlayback(page, process.env);
} finally {
  await browser.close();
}
