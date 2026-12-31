import { test, expect } from "@playwright/test";

test("Markdown review and duplicate skip through simulated native picker", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("textbox").fill("Expedition");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("button", { name: "Import and export" }).click();
  await page.evaluate(() => {
    const added: unknown[] = [];
    Object.assign(window, {
      added,
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(cmd: string, args: { request: string }) {
          if (cmd === "source_bytes")
            return new TextEncoder().encode("# Estuary 海").buffer;
          const r = JSON.parse(args.request);
          if (cmd === "exchange") {
            if (r.op === "sources")
              return { token: "a".repeat(32), count: 2, skipped: 0 };
            if (r.op === "list")
              return ["Survey/Tides.md", "Survey/Weather.md"].map(
                (path, index) => ({ path, index, size: 13 }),
              );
            if (r.op === "cancel") return;
          }
          if (cmd === "documents") {
            if (r.op === "probe") return [null, "b".repeat(32)];
            if (r.op === "add") {
              added.push(r);
              return { id: r.entry.id, board: "c".repeat(32) };
            }
          }
          throw Error(cmd);
        },
      },
    });
  });
  const picker = page.getByRole("button", { name: "Choose folder" });
  expect(
    await picker.evaluate((button) => button.scrollWidth <= button.clientWidth),
  ).toBe(true);
  await picker.click();
  await expect(page.getByText(/2 records · 1 duplicates/)).toBeVisible();
  const writes = () => page.evaluate(() => Reflect.get(window, "added"));
  expect(await writes()).toHaveLength(0);
  await page.getByRole("button", { name: "Import records" }).click();
  await expect(page.getByText(/1 imported · 1 skipped/)).toBeVisible();
  const added = await writes();
  expect(added).toHaveLength(1);
  expect(JSON.stringify(added)).toContain("Estuary 海");
});
