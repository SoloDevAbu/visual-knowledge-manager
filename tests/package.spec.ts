import { test, expect } from "@playwright/test";

test("simulated native package review, cancellation, and fresh workspace confirmation", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveText("Browser preview");
  await page.evaluate(() => {
    const ops: string[] = [];
    const report = {
      title: "Field journal",
      workspace: "1".repeat(32),
      boards: 4,
      items: 21,
      assets: 7,
      captures: 3,
      templates: 2,
      bytes: 1200,
      missing: 1,
    };
    Object.assign(window, {
      ops,
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(cmd: string, args: { request: string }) {
          if (cmd !== "exchange") throw Error(cmd);
          const r = JSON.parse(args.request);
          ops.push(r.op);
          if (r.op === "package") return "b".repeat(32);
          if (r.token !== "b".repeat(32)) throw Error("Wrong capability");
          if (r.op === "cancel") return;
          if (r.op === "inspect" || r.op === "restore") return report;
          throw Error("Unexpected invocation");
        },
      },
    });
  });
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("Import and export");
  await click("Choose .vkm file…");
  await expect(page.getByText(/Review import/)).toContainText("Field journal");
  await expect(page.getByText(/3 captures · 2 templates/)).toBeVisible();
  await expect(page.getByText(/1 unresolved/)).toBeVisible();
  const ops = () => page.evaluate(() => Reflect.get(window, "ops"));
  expect(await ops()).toEqual(["package", "inspect"]);
  await click("Discard preview");
  await expect.poll(ops).toEqual(["package", "inspect", "cancel"]);
  await click("Choose .vkm file…");
  await click("Import as new workspace");
  await expect(page.getByText(/Workspace imported/)).toBeVisible();
  expect(await ops()).toEqual([
    "package",
    "inspect",
    "cancel",
    "package",
    "inspect",
    "restore",
  ]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
