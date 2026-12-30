import { test, expect } from "@playwright/test";
import { filesFixture } from "./filesFixture";
import { previews } from "./previewFixture";

test("canvas edits during offline PDF indexing, final-page text and packaged Symbol data", async ({
  page,
  context,
  baseURL,
}) => {
  const remote: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && url.origin !== baseURL)
      remote.push(url.origin);
  });
  await page.addInitScript(filesFixture, 2);
  await page.goto("/");
  await page.evaluate(previews, { pages: 20 });
  await page.route(
    (url) =>
      url.origin === baseURL &&
      /^\/(assets|pdf-fonts)\/[\w.-]+$/.test(url.pathname),
    (route) =>
      route.fulfill({ path: "dist" + new URL(route.request().url()).pathname }),
  );
  await context.setOffline(true);
  let fontStatus = 0;
  page.on("response", (r) => {
    if (r.url().endsWith("/pdf-fonts/FoxitSymbol.pfb")) fontStatus = r.status();
  });
  await page.evaluate(async () => {
    const native = Reflect.get(window, "__TAURI_INTERNALS__");
    const invoke = native.invoke;
    const { asset, token } = await invoke("preview_begin", {
      id: "3".repeat(32),
    });
    const bytes = await invoke("preview_read", {
      token,
      offset: 0,
      length: asset.bytes,
    });
    const pdf = new TextDecoder().decode(bytes);
    // Keep object offsets valid when switching this generated fixture to Symbol.
    const symbol = new TextEncoder().encode(
      pdf.replace("/Helvetica", "/Symbol   "),
    ).buffer;
    const jobs = [bytes, symbol];
    let completed = 0;
    native.invoke = async (
      cmd: string,
      args: { body: string; token: string },
    ) => {
      if (cmd === "index_next")
        return jobs.length
          ? { ...asset, token: String(completed) }
          : { failed: false };
      if (cmd === "index_read") {
        if (!completed) {
          document.body.dataset.reading = "yes";
          await new Promise<void>((resolve) =>
            window.addEventListener("resume-transfer", () => resolve(), {
              once: true,
            }),
          );
        }
        return jobs[0];
      }
      if (cmd === "index_finish") {
        if (args.token !== String(completed) || !args.body)
          throw Error("Missing extracted text");
        if (!completed)
          document.body.dataset.match = String(
            args.body.includes("Lighthouse"),
          );
        jobs.shift();
        document.body.dataset.extracted = String(++completed);
        return;
      }
      return invoke(cmd, args);
    };
    window.dispatchEvent(new Event("search-changed"));
  });
  await expect(page.locator("body")).toHaveAttribute("data-reading", "yes", {
    timeout: 10000,
  });
  await page.getByRole("button", { name: "Import files", exact: true }).click();
  const board = page.locator(".surface");
  await expect(board).toHaveAttribute("data-selected", "2");
  await board.press("Control+g");
  await expect(board).toHaveAttribute("data-edits", "2");
  await page.evaluate(() => window.dispatchEvent(new Event("resume-transfer")));
  await expect(page.locator("body")).toHaveAttribute("data-extracted", "2", {
    timeout: 15000,
  });
  expect(fontStatus).toBe(200);
  await expect(page.locator("body")).toHaveAttribute("data-match", "true");
  expect(remote).toEqual([]);
});
