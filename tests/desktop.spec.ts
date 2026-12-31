import { test, expect } from "@playwright/test";

test("simulated desktop commands protect modal input and review Open With grants before import", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const operations: string[] = [];
    Object.assign(window, {
      operations,
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(cmd: string, args: { request: string }) {
          if (cmd === "initialize")
            return {
              version: "0.1.0",
              preferences: {
                workspace: null,
                board: null,
                theme: "light",
                revision: 0,
              },
            };
          if (cmd === "index_next") return { failed: false };
          if (cmd === "capture_shortcut") return "Mod+Shift+Space";
          if (cmd === "productivity")
            return { tabs: [], pinned: [], recent: [], keys: {} };
          if (cmd !== "exchange") throw Error(cmd);
          const action = JSON.parse(args.request);
          operations.push(action.op);
          if (action.op === "claim") return "b".repeat(32);
          if (action.token !== "b".repeat(32))
            throw Error("Unrecognized grant");
          if (action.op === "cancel") return;
          if (action.op === "inspect")
            return {
              workspace: "a".repeat(32),
              title: "資料 – Field notes",
              boards: 2,
              items: 31,
              assets: 1,
              captures: 0,
              templates: 0,
              missing: 0,
              bytes: 1200,
            };
          throw Error("Unexpected transfer");
        },
      },
    });
  });
  const modules: string[] = [];
  page.on("request", (r) => {
    if (/assets\/(Panel|Settings|Content|Guide)-/.test(r.url()))
      modules.push(r.url());
  });
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveText("Local · v0.1.0");
  expect(modules).toEqual([]);
  await page.getByRole("button", { name: "Command palette" }).waitFor();
  const dispatch = (detail: string) =>
    page.evaluate(
      (id) =>
        window.dispatchEvent(new CustomEvent("vkm-command", { detail: id })),
      detail,
    );
  const ops = () => page.evaluate(() => Reflect.get(window, "operations"));
  await dispatch("settings");
  await expect(
    page.getByRole("checkbox", { name: "Dark theme" }),
  ).toBeVisible();
  await dispatch("shortcuts");
  const close = page.getByRole("button", { name: "Close shortcuts" });
  await expect(close).toBeVisible();
  await dispatch("openPackage");
  await expect(close).toBeVisible();
  expect(await ops()).toEqual([]);
  await close.click();
  await dispatch("openPackage");
  const dialog = page.getByRole("dialog", { name: "Import and export" });
  await expect(dialog.getByRole("status")).toContainText("資料 – Field notes");
  await expect(
    dialog.getByRole("button", { name: "Import as new workspace" }),
  ).toBeEnabled();
  expect(await ops()).toEqual(["claim", "inspect"]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect.poll(ops).toEqual(["claim", "inspect", "cancel"]);
});
